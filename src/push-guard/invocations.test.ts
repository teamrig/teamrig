import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { configWrite, findGitInvocations, HELD_PLACE, shellVariables, type ConfigValue, type GitConfigReader, type GitInvocations } from './invocations.ts';
import { parseShell, type ShellDialect, type ShellWord } from './tokenizer.ts';

/** A resolved start folder, as the hook gives one. */
const CWD = resolve('/work/app');

/** Git config with these aliases; `alias.broken` cannot be read. Records every read. */
class FakeConfig implements GitConfigReader {
  readonly reads: string[] = [];
  private readonly values: ReadonlyMap<string, string>;

  constructor(values: Readonly<Record<string, string>>) {
    this.values = new Map(Object.entries(values));
  }

  config(dir: string, key: string): ConfigValue {
    this.reads.push(`${dir}:${key}`);
    if (key === 'alias.broken') {
      return { kind: 'unreadable', reason: 'git exited 3: fatal: bad config' };
    }
    const value = this.values.get(key);
    return value === undefined ? { kind: 'unset' } : { kind: 'set', value };
  }
}

const ALIASES = {
  'alias.p': 'push origin main',
  'alias.sp': '!git push origin main',
  'alias.loop': 'loop',
  'alias.fwd': 'p',
  'alias.cd2': '!cd sub && git status',
};

function find(command: string, dialect: ShellDialect = 'bash', git: GitConfigReader = new FakeConfig(ALIASES)): GitInvocations {
  return findGitInvocations(command, { cwd: CWD, home: '/u', dialect, git });
}

const show = (word: ShellWord): string => (word.dynamic ? `~${word.text}` : word.text);

/** Each invocation as `dir|subcommand|args`, with `|cfg` when config is overridden; `?` for an unknown folder. */
function invocations(command: string, dialect: ShellDialect = 'bash'): string[] {
  return find(command, dialect).invocations.map(
    (found) => `${found.dir ?? '?'}|${found.subcommand}|${found.args.map(show).join(' ')}${found.configOverride ? '|cfg' : ''}`,
  );
}

/** Each doubt as its reason, prefixed `g:` when gated on a push and `!:` when it always asks. */
function doubts(command: string, dialect: ShellDialect = 'bash'): string[] {
  return find(command, dialect).doubts.map((doubt) => `${doubt.gated ? 'g' : '!'}:${doubt.reason}`);
}

function expectInvocations(rows: readonly (readonly [string, readonly string[]])[], dialect: ShellDialect = 'bash'): void {
  for (const [command, expected] of rows) {
    assert.deepEqual(invocations(command, dialect), expected, command);
    assert.deepEqual(doubts(command, dialect), [], command);
  }
}

function expectDoubt(command: string, expected: string, dialect: ShellDialect = 'bash'): void {
  assert.deepEqual(doubts(command, dialect), [expected], command);
}

const SUB = resolve(CWD, 'sub');

describe('findGitInvocations: global options', () => {
  it('reads -C, --git-dir and their folders', () => {
    expectInvocations([
      ['git status', [`${CWD}|status|`]],
      ['git -C sub push origin main', [`${SUB}|push|origin main`]],
      ['git -C "$D" push', ['?|push|']],
      ["git -C '' push", [`${CWD}|push|`]],
      ['git --git-dir=../o/.git push', [`${resolve(CWD, '../o/.git')}|push|`]],
      ['git -C sub --git-dir=.git push', [`${resolve(SUB, '.git')}|push|`]],
      ['git --git-dir="$G" push', ['?|push|']],
      ['git --namespace x push', [`${CWD}|push|`]],
      ['git --exec-path=/x push', [`${CWD}|push|`]],
    ]);
  });

  it('marks config overrides that may change where a push goes', () => {
    expectInvocations([
      ['git -c push.default=matching push', [`${CWD}|push||cfg`]],
      ['git -c user.name=x push', [`${CWD}|push|`]],
      ['git -c "$K" push', [`${CWD}|push||cfg`]],
    ]);
  });

  it('runs nothing for an informational option or a missing value', () => {
    expectInvocations([
      ['git --version push', []],
      ['git --help', []],
      ['git -c', []],
    ]);
  });

  it('doubts a subcommand only known when it runs', () => {
    for (const command of ['git "$SUB" origin main', 'git --"$X" push', 'git "$OPT" push']) {
      expectDoubt(command, 'g:the git command it runs is only known when it runs');
    }
  });
});

describe('findGitInvocations: aliases', () => {
  it('expands -c aliases, including shell aliases and any case', () => {
    expectInvocations([
      ["git -c alias.q='push origin main' q", [`${CWD}|push|origin main`]],
      ["git -c 'alias.q=!git push origin main' q", [`${CWD}|push|origin main`]],
      ['git -c alias.Q=status q', [`${CWD}|status|`]],
    ]);
  });

  it('expands config aliases, chained and shell ones, in the folder they run in', () => {
    expectInvocations([
      ['git p', [`${CWD}|push|origin main`]],
      ['git fwd', [`${CWD}|push|origin main`]],
      ['git sp', [`${CWD}|push|origin main`]],
      ['git cd2', [`${SUB}|status|`]],
      ['git nothere', []],
    ]);
    const git = new FakeConfig(ALIASES);
    find('git -C sub p', 'bash', git);
    assert.deepEqual(git.reads, [`${SUB}:alias.p`]);
  });

  it('expands an alias set earlier in the line', () => {
    expectInvocations([
      ["git config alias.q 'push origin main' && git q", [`${CWD}|config|alias.q push origin main`, `${CWD}|push|origin main`]],
      ["git config set alias.q 'push origin main' && git q", [`${CWD}|config|set alias.q push origin main`, `${CWD}|push|origin main`]],
      ["git config -f x alias.q 'push' && git q", [`${CWD}|config|-f x alias.q push`, `${CWD}|push|`]],
      ['git config alias.Q status && git q', [`${CWD}|config|alias.Q status`, `${CWD}|status|`]],
      ['git config --get alias.q && git q', [`${CWD}|config|--get alias.q`]],
      ['git config get alias.q && git q', [`${CWD}|config|get alias.q`]],
      ['git config --unset alias.q x && git q', [`${CWD}|config|--unset alias.q x`]],
      ['git config alias.q', [`${CWD}|config|alias.q`]],
    ]);
  });

  it('doubts an alias it cannot read', () => {
    expectDoubt('git -c "alias.q=$X" q', 'g:"git q" is an alias whose value is only known when it runs');
    expectDoubt('git --config-env=alias.q=ENV q', 'g:"git q" is an alias whose value is only known when it runs');
    expectDoubt('git config alias.q "$V" && git q', 'g:"git q" is an alias whose value is only known when it runs');
    expectDoubt('git -c core.x=1 -c "$K" zz', 'g:"git zz" may be an alias a config override sets');
    expectDoubt('cd "$D" && git nothere', 'g:"git nothere" may be an alias of a repository only known when it runs');
    expectDoubt('git broken', '!:git could not read whether "git broken" is an alias (git exited 3: fatal: bad config)');
    expectDoubt('git loop', '!:git aliases nest too deep to read');
  });

  it("splits an alias value by git's own rules, one reading, a CR a plain separator (T2016)", () => {
    expectInvocations([
      ["git -c alias.q=$'push\\r--no-verify origin' q", [`${CWD}|push|--no-verify origin`]],
      ["git -c 'alias.q=push $R;x' q", [`${CWD}|push|$R;x`]],
      ["git -c 'alias.q=commit -m \"a b\"' q", [`${CWD}|commit|-m a b`]],
    ]);
    const git = new FakeConfig({ 'alias.pv': 'push\r--no-verify' });
    assert.deepEqual(
      find('git pv origin main', 'bash', git).invocations.map((found) => `${found.subcommand}|${found.args.map(show).join(' ')}`),
      ['push|--no-verify origin main'],
    );
  });

  it('doubts an alias whose value git refuses, on a line that mentions a push', () => {
    expectDoubt(`git -c 'alias.q=push "origin' q`, 'g:git refuses an alias value whose quote never closes');
  });
});

describe('findGitInvocations: commands git runs', () => {
  it('reads submodule foreach, rebase --exec, bisect run and filter-branch filters', () => {
    expectInvocations([
      ["git submodule foreach 'git push'", [`${CWD}|submodule|foreach git push`, '?|push|']],
      ['git submodule --quiet foreach --recursive git push origin main', [`${CWD}|submodule|--quiet foreach --recursive git push origin main`, '?|push|origin main']],
      ['git submodule foreach', [`${CWD}|submodule|foreach`]],
      ['git submodule update', [`${CWD}|submodule|update`]],
      ["git rebase -x 'git push' main", [`${CWD}|rebase|-x git push main`, `${CWD}|push|`]],
      ["git rebase --exec='git push' main", [`${CWD}|rebase|--exec=git push main`, `${CWD}|push|`]],
      ['git rebase -xgit\\ push main', [`${CWD}|rebase|-xgit push main`, `${CWD}|push|`]],
      ['git bisect run git push', [`${CWD}|bisect|run git push`, `${CWD}|push|`]],
      ['git bisect run', [`${CWD}|bisect|run`]],
      ["git filter-branch --tree-filter 'git push' HEAD", [`${CWD}|filter-branch|--tree-filter git push HEAD`, '?|push|']],
    ]);
  });

  it('reads git-<builtin> programs, and no git extension', () => {
    expectInvocations([
      ['git-push origin main', [`${CWD}|push|origin main`]],
      ['git-foo', []],
    ]);
  });
});

describe('findGitInvocations: variables', () => {
  it('moves git by GIT_DIR and overrides config by GIT_CONFIG*', () => {
    expectInvocations([
      ['GIT_DIR=../o/.git git push', [`${resolve(CWD, '../o/.git')}|push|`]],
      ['GIT_DIR="$G" git push', ['?|push|']],
      ['GIT_COMMON_DIR=x git push', ['?|push|']],
      ['GIT_CONFIG_GLOBAL=x git push', [`${CWD}|push||cfg`]],
    ]);
  });

  it('treats a variable set in the shell earlier in the line as unknown', () => {
    expectInvocations([
      ['export GIT_DIR=x; git push', ['?|push|']],
      ['GIT_DIR=x; git push', ['?|push|']],
      ['export GIT_CONFIG_COUNT=1; git status', [`${CWD}|status||cfg`]],
    ]);
    expectInvocations([["$env:GIT_DIR = 'x'; git push", ['?|push|']]], 'powershell');
    expectInvocations([['set GIT_DIR=x& git push', ['?|push|']]], 'cmd');
  });
});

describe('findGitInvocations: scripts and shells', () => {
  it('follows folders a same-shell script moves, and no nested shell', () => {
    expectInvocations([
      ["eval 'cd sub'; git push", [`${SUB}|push|`]],
      ["bash -c 'cd sub'; git push", [`${CWD}|push|`]],
      ['env -C sub git push', [`${SUB}|push|`]],
      [`${'eval '.repeat(8)}git push`, [`${CWD}|push|`]],
    ]);
  });

  it('marks arguments read from stdin, and reads a heredoc or here-string only when a shell runs it', () => {
    expectInvocations([
      ['xargs git push < x', [`${CWD}|push|~<stdin>`]],
      ['cat <<EOF\ngit push\nEOF', []],
      ['bash <<EOF\ngit push\nEOF', [`${CWD}|push|`]],
      ["bash <<'EOF'\ncd sub\nEOF\ngit push", [`${CWD}|push|`]],
      ['bash <<< "git push"', [`${CWD}|push|`]],
      ["pwsh -Command - <<'EOF'\ngit push\nEOF", [`${CWD}|push|`]],
      ['cmd <<EOF\ngit push\nEOF', [`${CWD}|push|`]],
    ]);
  });

  it('hands a heredoc down a pipe only through a plain cat', () => {
    expectInvocations([
      ['cat <<EOF | bash\ngit push\nEOF', [`${CWD}|push|`]],
      ['cat - <<EOF |& bash -s\ngit push\nEOF', [`${CWD}|push|`]],
      ['cat <<EOF | bash -s $(echo x)\ngit push\nEOF', [`${CWD}|push|`]],
    ]);
    for (const line of [
      'cat <<EOF | tee x | bash\ngit push\nEOF',
      'cat <<EOF > /dev/stdout | bash\ngit push\nEOF',
      'cat x <<EOF | bash\ngit push\nEOF',
      'cat <<EOF; bash\ngit push\nEOF',
      'cat <<EOF | bash < x.sh\ngit push\nEOF',
      'bash < x.sh',
      'xargs bash <<EOF\ngit push\nEOF',
    ]) {
      expectDoubt(line, 'g:a shell reads its commands from stdin');
    }
  });

  it('doubts a push held in quoted text, and reads a substitution a shell runs as commands', () => {
    const held = '!:it holds a quoted command substitution that pushes, which bash runs if an expansion reads it again';
    // bash expands held text left to right, so a push before the point where it never closes still runs.
    for (const line of ["x='$(git push origin main)'; echo ${x@P}", "x='a[$(git push)]'; echo $((x))", "export X='`git push`'", "echo 'a[$(git p)]'", 'x="a[\\$(git push)]"; let y=x', "echo '$(git push) $('"]) {
      expectDoubt(line, held);
    }
    expectDoubt("echo '$(git $SUB)'", `g:the git command it runs is only known when it runs${HELD_PLACE}`);
    expectDoubt(`echo "\\\${x:-'\\$(git push)'}"`, 'g:it holds quoted text the guard cannot read for the commands bash runs if an expansion reads it again');
    expectInvocations([
      [`grep -n "^##\\|push(\\\`##\\|'## " file`, []],
      ["echo '$(git status'", []],
      ["git commit -m 'run $(git status) first'", [`${CWD}|commit|-m run $(git status) first`]],
      ["bash -c 'echo $(git push origin feat)'", [`${CWD}|push|origin feat`]],
      ["eval 'echo $(git push)'", [`${CWD}|push|`]],
      ['echo "$(git push)"', [`${CWD}|push|`]],
    ]);
  });

  it('doubts a push in any word, but other doubts of held text only where bash may read it again (#1471)', () => {
    const held = '!:it holds a quoted command substitution that pushes, which bash runs if an expansion reads it again';
    const stdinShell = `g:a shell reads its commands from stdin${HELD_PLACE}`;
    // A push held in any word is a doubt: perl runs backticks in its code as shell commands.
    for (const line of ["perl -e 'print `git push`'", "read 'a[$(git push)]'", "echo '$(git push)' > x.sh", "sed -i 's/x/$(git push)/' run.sh"]) {
      expectDoubt(line, held);
    }
    // PS4 is also a variable a shell runs as commands later, which is a doubt of its own.
    for (const line of ["PS4='$(git push)'", "PS4='$(git push)' bash -xc true"]) {
      assert.deepEqual(doubts(line), ['!:it sets a variable a shell runs as commands later to a push', held], line);
    }
    // With no redirection the push doubt is the only one: no gated doubt comes from the held text.
    expectDoubt("echo '$(git push)'", held);
    assert.deepEqual(doubts("echo '$(git push)' > >(bash)"), ['g:a shell reads its commands from stdin', held]);
    // A plain argument of another program is data: its held text raises no gated doubt, and the push is judged as written.
    expectInvocations([
      ["perl -pe 's/`bash`/x/' f && git push", [`${CWD}|push|`]],
      ["sed 's/x/`bash`/' run.sh", []],
      ["/usr/bin/perl -pe 's/`bash`/x/' f | head", []],
      ["echo '$(x)' > /dev/null", []],
      ["perl -pe 's/`bash`/x/' f > /dev/null 2>&1", []],
    ]);
    // Where bash may read it again the gated doubts stay: a builtin under any spelling, a reserved word, a function or
    // alias the line defines, a program only known when it runs, an assignment, a variable bash runs as commands.
    for (const line of [
      "read 'a[`bash`]'",
      "command read 'a[`bash`]'",
      "builtin read 'a[`bash`]'",
      "\\read 'a[`bash`]'",
      "'read' 'a[`bash`]'",
      "echo '`bash`'",
      "[[ -v 'a[`bash`]' ]]",
      "p() { :; }; p '`bash`'",
      "alias perl=eval\nperl '`bash`'",
      "X='`bash`' perl -e 1",
      'x=$(perl -pe \'s/`bash`/x/\' f)',
      ...['PROMPT_COMMAND', 'BASH_ENV', 'ENV', 'PS0', 'PS1', 'PS2', 'PS4'].map((name) => `${name}='\`bash\`'`),
      "PS4='`bash`' bash -xc true",
    ]) {
      expectDoubt(line, stdinShell);
    }
    assert.deepEqual(doubts("$P '`bash`'"), ['g:the program it runs is only known when it runs', stdinShell]);
    // Text written for a later line: an output redirection but to /dev/null, a pipe into what stores it, an in-place edit.
    for (const line of [
      "perl -pe 's/`bash`/x/' f > out.sh",
      "perl -pe 's/`bash`/x/' f >> out.sh",
      "perl -pe 's/`bash`/x/' f &> out.sh",
      'perl -pe \'s/`bash`/x/\' f > "$OUT"',
      "perl -pe 's/`bash`/x/' f >&3",
      "perl -pe 's/`bash`/x/' f | tee out.sh",
      "perl -pe 's/`bash`/x/' f | sort > out.sh",
      "{ perl -pe 's/`bash`/x/' f; } > out.sh",
      "exec > out.sh; perl -pe 's/`bash`/x/' f",
      "sed -i 's/x/`bash`/' run.sh",
      "perl -pi -e 's/x/`bash`/' run.sh",
    ]) {
      expectDoubt(line, stdinShell);
    }
  });

  it('reads the held text of a launched shell\'s words other than its script, which the script may read again (T6606)', () => {
    const held = '!:it holds a quoted command substitution that pushes, which bash runs if an expansion reads it again';
    // A positional argument or a variable set for the shell is data its script may expand again (`${1@P}`).
    for (const line of [
      "bash -c 'echo ${1@P}' _ '$(git push origin main)'",
      "sh -c 'echo ${1@P}' _ '`git push`'",
      "su -c'echo ${1@P}' root _ '$(git push)'",
      "su --command='echo ${1@P}' root _ '$(git push)'",
      "x='$(git push origin main)' bash -c 'echo ${x@P}'",
    ]) {
      expectDoubt(line, held);
    }
    // The script word itself is read as commands, not as held text.
    expectInvocations([
      ["bash -c 'echo $(git push origin feat)'", [`${CWD}|push|origin feat`]],
      ["su -c'echo $(git push origin feat)' root", [`${CWD}|push|origin feat`]],
      ["su --command='echo $(true)' root", []],
      ["eval 'echo $(git push)'", [`${CWD}|push|`]],
    ]);
  });

  it('says a doubt came from quoted text bash may read again, once, so the refusal points at that text (T3148)', () => {
    // An in-place edit writing doc text that names a shell in backticks: the doubt is the held `Bash`, not perl.
    const edit = "perl -0pi -e 's/(x)/$1| `Bash` and `PowerShell` |/' hooks.md\necho push";
    assert.deepEqual(doubts(edit), [`g:a shell reads its commands from stdin${HELD_PLACE}`, `g:a shell reads its commands from stdin${HELD_PLACE}`]);
    // Held text inside held text keeps one note; a doubt of the line itself, and unread held text, carry none.
    assert.deepEqual(doubts('echo "\\$(echo \'\\$(bash)\')"'), [`g:a shell reads its commands from stdin${HELD_PLACE}`]);
    assert.deepEqual(doubts('bash < x.sh'), ['g:a shell reads its commands from stdin']);
    expectDoubt(`echo "\\\${x:-'\\$(git push)'}"`, 'g:it holds quoted text the guard cannot read for the commands bash runs if an expansion reads it again');
  });

  it("reads a teamrig record command's prose as data only where nothing reads it again as shell (T3148)", () => {
    expectInvocations([
      ["teamrig update T1 --note 'the `git push` line'", []],
      ["teamrig update T2928 --title 'remote add' --description 'a plain `git remote add` then `git push up feat`'", []],
    ]);
    const held = '!:it holds a quoted command substitution that pushes, which bash runs if an expansion reads it again';
    // A flag that takes no prose, a value joined by `=` (teamrig takes only the next word), a command that writes no
    // record, a word past the value, a teamrig an alias turns into eval and output a substitution takes all still
    // doubt; push.test.ts holds the other forms (T6785).
    for (const line of [
      "teamrig update T1 --other '`git push`'",
      "teamrig inbox add --to lead --text='run `git push` by hand'",
      "teamrig ask --question 'may I `git push --force`?'",
      "teamrig update T1 --note x '`git push`'",
      "alias teamrig=eval\nteamrig update T1 --note '`git push`'",
      "x=$(teamrig update T1 --note '`git push`')",
    ]) {
      assert.ok(doubts(line).includes(held), line);
    }
  });

  it('reads the git a package runner or a version manager starts, in its folder and with its variables (T3069)', () => {
    // A shell line is read once in each dialect its shell may read it in: bash, cmd and PowerShell.
    const everyDialect = (found: string): string[] => [found, found, found];
    expectInvocations([
      ['npx -c "git push origin main"', everyDialect(`${CWD}|push|origin main`)],
      ['npm exec --call "cd sub && git push"', everyDialect(`${SUB}|push|`)],
      ['npx bash -c "git push origin main"', [`${CWD}|push|origin main`]],
      ['pnpm exec sh -c "git push"', [`${CWD}|push|`]],
      ['pnpm dlx -c git push origin main', everyDialect(`${CWD}|push|origin main`)],
      ['yarn exec git push', [`${CWD}|push|`]],
      ['bunx git push', [`${CWD}|push|`]],
      ['corepack npx -c "git push"', everyDialect(`${CWD}|push|`)],
      ['volta run --node 20 git push', [`${CWD}|push|`]],
      ['fnm exec --using 20 git push', [`${CWD}|push|`]],
      ['nvm exec 20 git push', [`${CWD}|push|`]],
      ['uv run --python 3.12 git push', [`${CWD}|push|`]],
      ['uv run --directory sub git push origin main', [`${SUB}|push|origin main`]],
      ['uv --directory sub run bash -c "git push"', [`${SUB}|push|`]],
      ['env -C sub npx git push', [`${SUB}|push|`]],
      ['GIT_CONFIG_COUNT=1 npx git push', [`${CWD}|push||cfg`]],
      ['npm test', []],
      ['npx tsc --noEmit', []],
      ['uv run pytest -q', []],
    ]);
    const runTime = doubts('npx -c "$CMD"');
    assert.ok(runTime.length > 0, runTime.join());
    assert.ok(runTime.every((doubt) => doubt.startsWith('g:')), runTime.join());
    expectDoubt(`${'npx '.repeat(9)}git push`, '!:package runners nest too deep to read');
  });

  it("reads a package runner's shell line in bash, cmd and PowerShell, as the line or an .npmrc may pick any of them", () => {
    // bash and PowerShell both join p''ush into push; cmd keeps the quotes. Each distinct push is listed once.
    const pushes = (command: string): string[] => [...new Set(invocations(command).filter((found) => found.includes('|push|')))];
    assert.deepEqual(pushes(`npx --script-shell=bash -c "git p''ush origin main"`), [`${CWD}|push|origin main`]);
    assert.deepEqual(pushes(`npm_config_script_shell=bash npx -c "git p''ush origin main"`), [`${CWD}|push|origin main`]);
    assert.deepEqual(pushes(`npm --script-shell bash exec -c "git p''ush origin main"`), [`${CWD}|push|origin main`]);
    assert.deepEqual(pushes('npx -c "git p^ush origin main"'), [`${CWD}|push|origin main`]);
    assert.deepEqual(find('npx -c "git status"').readings, [{ start: 0, ends: [1, 2, 3] }]);
    assert.deepEqual(find('npx git status').readings, []);
  });

  it('doubts a shell line a package runner hands to a shell the line names that the guard cannot read', () => {
    expectDoubt('npx --script-shell=node -c "x"', '!:a package runner hands its command line to node, a shell the guard cannot read');
    expectDoubt('npm_config_script_shell=python3 npx -c "x"', '!:a package runner hands its command line to python3, a shell the guard cannot read');
    expectDoubt('ComSpec=C:/tools/run.exe npm exec -c "x"', '!:a package runner hands its command line to run, a shell the guard cannot read');
    expectDoubt('npx --script-shell "$S" -c "x"', '!:a package runner hands its command line to a shell only known when it runs');
    for (const command of ['npx --script-shell=bash -c "git status"', 'ComSpec=C:/Windows/System32/cmd.exe npx -c "git status"', 'npx --script-shell=pwsh -c "git status"']) {
      assert.deepEqual(doubts(command), [], command);
    }
  });

  it('doubts what it cannot read', () => {
    expectDoubt('bash -c "$CMD"', 'g:the program it runs is only known when it runs');
    expectDoubt('pwsh -c "$CMD"', 'g:it hands PowerShell a command line built from bash variables');
    expectDoubt('echo "unclosed', 'g:part of it cannot be read, as a quote, bracket or substitution never closes');
    expectDoubt('echo "a`0b', 'g:part of it cannot be read, as a quote, bracket or substitution never closes', 'powershell');
    expectDoubt('git log a`0b', "g:its words differ by the shell's version, its host or how it is started", 'powershell');
    expectDoubt('git log "a`u{2d}b"', "g:its words differ by the shell's version, its host or how it is started", 'powershell');
    expectDoubt('git log a\rb', "g:its words differ by the shell's version, its host or how it is started");
    expectDoubt('git log a^\nb', "g:its words differ by the shell's version, its host or how it is started", 'cmd');
    expectDoubt(`${'eval '.repeat(9)}git push`, '!:scripts nest too deep to read');
  });

  it('doubts words the readings split only where the command they split runs git or leaves a doubt (T6857)', () => {
    const split = "g:its words differ by the shell's version, its host or how it is started";
    // A fixed program that runs no git runs the same in every reading, so its split words are no doubt.
    for (const [command, dialect] of [
      ['echo a`0b', 'powershell'],
      ['echo "a`u{2d}b"', 'powershell'],
      [`teamrig set T1 --status done --note 'proof: the push "went through" fine'`, 'powershell'],
      ['echo a\rb', 'bash'],
      ['echo a^\nb', 'cmd'],
    ] as const) {
      assert.deepEqual(doubts(command, dialect), [], command);
    }
    // A program only known when it runs, a shell that runs the split text, or git itself still doubts, the split first.
    for (const command of [`& $tool set --note 'the push "went through" fine'`, 'Invoke-Expression "echo a`0; git log"', `git commit -m 'the push "went through" fine'`]) {
      assert.equal(doubts(command, 'powershell')[0], split, command);
    }
    // A program every reading names alike still doubts when a command they split feeds it what it runs.
    assert.equal(doubts('echo "a\rb" | xargs git log')[0], split);
    // A command every reading holds as it is reads with confidence beside one they split.
    assert.deepEqual(doubts(`git status; teamrig set T1 --note 'the push "went through" fine'`, 'powershell'), []);
  });

  it('says whether a word the line runs, or a script, alias or heredoc it reads, names a push', () => {
    const mentions = (command: string): boolean => find(command).mentionsPush;
    const named = ['echo push', 'git p', 'x --push', 'git-push.exe x', 'X=push; y', 'cat <<EOF | bash\npush\nEOF', 'cat <<EOF\npush\nEOF', 'cat <<A <<B\npush\nA\nB', 'echo "unclosed push'];
    assert.deepEqual(named.map(mentions), new Array<boolean>(named.length).fill(true));
    const unnamed = [
      'git status',
      'git -c alias.Q=status q',
      'wc -l src/push-guard/*.ts',
      'tail x-push.log',
      'echo ok # push',
      'echo done > push.log',
      "cat >> notes.md <<'EOF'\nthe push is done\nEOF",
      'cat > /tmp/n - <<EOF\npush\nEOF',
    ];
    assert.deepEqual(unnamed.map(mentions), new Array<boolean>(unnamed.length).fill(false));
  });
});

describe('shellVariables', () => {
  const variables = (line: string, dialect: ShellDialect): string[] => shellVariables(parseShell(line, dialect).commands[0]?.words ?? [], dialect);

  it('reads bash setters and bare assignments, not a program prefix', () => {
    assert.deepEqual(variables('export A=1 B=2 C', 'bash'), ['A', 'B']);
    assert.deepEqual(variables('A=1 B=2', 'bash'), ['A', 'B']);
    assert.deepEqual(variables('A+=1 b[0]=2', 'bash'), ['A', 'b']);
    assert.deepEqual(variables('a[b[0]]=1 b[1 + 2]=2', 'bash'), ['a', 'b']);
    assert.deepEqual(variables('b[1 + 2]=2 echo', 'bash'), []);
    assert.deepEqual(variables('export A+=1', 'bash'), ['A']);
    assert.deepEqual(variables('A=1 echo', 'bash'), []);
    assert.deepEqual(variables('echo A=1', 'bash'), []);
    assert.deepEqual(shellVariables([], 'bash'), []);
  });

  it('reads PowerShell env assignments and env: items', () => {
    assert.deepEqual(variables('$env:X = 1', 'powershell'), ['X']);
    assert.deepEqual(variables('$env:X=1', 'powershell'), ['X']);
    assert.deepEqual(variables('$env:X += 1', 'powershell'), ['X']);
    assert.deepEqual(variables('$env:X', 'powershell'), []);
    assert.deepEqual(variables('Set-Item env:X 1', 'powershell'), ['X']);
    assert.deepEqual(variables('ni env:\\Y 1', 'powershell'), ['Y']);
    assert.deepEqual(variables('Set-Item foo 1', 'powershell'), []);
  });

  it("reads cmd's set", () => {
    assert.deepEqual(variables('set X=1', 'cmd'), ['X']);
    assert.deepEqual(variables('echo X=1', 'cmd'), []);
  });
});

describe('configWrite', () => {
  /** What `git config <args>` writes, as `set key value`, `unset key` or `none`. */
  const write = (line: string): string => {
    const found = configWrite(parseShell(line, 'bash').commands[0]?.words.slice(2) ?? []);
    if (found === undefined) {
      return 'none';
    }
    return found.kind === 'set' ? `set ${show(found.key)} ${show(found.value)}` : `unset ${show(found.key)}`;
  };

  it('reads a set or an unset in either form, past the options and their values', () => {
    const rows: readonly (readonly [string, string])[] = [
      ['git config alias.q status', 'set alias.q status'],
      ['git config --global -f x --type=bool core.hooksPath /dev/null', 'set core.hooksPath /dev/null'],
      ['git config --file=x alias.q push', 'set alias.q push'],
      ["git config set --global alias.q 'push origin'", 'set alias.q push origin'],
      ['git config "$K" v', 'set ~$K v'],
      ['git config --unset core.hooksPath', 'unset core.hooksPath'],
      ['git config --unset-all alias.q x', 'unset alias.q'],
      ['git config unset --global core.hooksPath', 'unset core.hooksPath'],
    ];
    for (const [line, expected] of rows) {
      assert.equal(write(line), expected, line);
    }
  });

  it('reads none for a read, an edit, a section change or a line with no key or value', () => {
    for (const line of ['git config --get alias.q', 'git config get alias.q', 'git config --list', 'git config list', 'git config edit', 'git config --rename-section a b', 'git config alias.q', 'git config', 'git config unset']) {
      assert.equal(write(line), 'none', line);
    }
  });
});

describe('findGitInvocations: hooks overrides', () => {
  const overrides = (command: string): (string | undefined)[] => find(command).invocations.map((found) => found.hooksOverride);

  it('records what may turn the hooks off on every git run it reaches, hooked or not, and nothing on a plain one', () => {
    assert.deepEqual(overrides('HUSKY=0 git status'), ['HUSKY=0']);
    assert.deepEqual(overrides('git -c core.hooksPath=x status && git status'), ['-c core.hooksPath=x', undefined]);
    assert.deepEqual(overrides('git --config-env=core.hooksPath=H status'), ['--config-env core.hooksPath=H']);
    assert.deepEqual(overrides('export HUSKY_SKIP_HOOKS=1; git status; git log'), ['HUSKY_SKIP_HOOKS set in its shell', 'HUSKY_SKIP_HOOKS set in its shell']);
    assert.deepEqual(overrides('HUSKY=0 git sp'), ['HUSKY=0'], 'a shell alias stands for the git it runs, which keeps the override');
    assert.deepEqual(overrides('HUSKY=1 git status; git -c user.name=x status'), [undefined, undefined]);
  });
});

describe('findGitInvocations: the search path of cd in a script git runs', () => {
  it('knows no folder after a relative cd in one that inherits a search path', () => {
    for (const line of [
      'CDPATH=/srv git rebase --exec "cd sub; git status" base',
      'export CDPATH=/srv; git rebase -x "cd sub; git status" base',
      'CDPATH=/srv git bisect run bash -c "cd sub; git status"',
      'CDPATH=/srv git cd2',
    ]) {
      assert.equal(invocations(line).at(-1), '?|status|', line);
    }
  });

  it('follows the cd in one that inherits none, or whose cd does not search', () => {
    for (const line of [
      'git rebase --exec "cd sub; git status" base',
      'CDPATH=/srv git rebase --exec "cd ./sub; git status" base',
      'export CDPATH=/srv; CDPATH= git rebase --exec "cd sub; git status" base',
      'git bisect run bash -c "cd sub; git status"',
      'git cd2',
    ]) {
      assert.equal(invocations(line).at(-1), `${resolve(CWD, 'sub')}|status|`, line);
    }
  });
});

describe('findGitInvocations: a home folder the line sets', () => {
  it('knows no folder for a ~ git is handed, or for a script git runs that goes home', () => {
    for (const line of [
      'HOME=/srv; git -C ~/x status',
      'HOME=/srv; git -C ~ status',
      'HOME=/srv; git --git-dir ~/x/.git status',
      'HOME=/srv; GIT_DIR=~/x/.git git status',
      'HOME=/srv git rebase --exec "cd; git status" base',
      'export HOME=/srv; git rebase -x "cd ~/x; git status" base',
    ]) {
      assert.equal(invocations(line).at(-1), '?|status|', line);
    }
  });

  it("reads the words of a command by its shell's own home folder, not by the one set for git", () => {
    assert.equal(invocations('HOME=/srv git -C /abs status').at(-1), `${resolve('/abs')}|status|`);
    assert.equal(invocations('HOME=/srv git -C ~/x status').at(-1), invocations('git -C ~/x status').at(-1));
    assert.notEqual(invocations('git -C ~/x status').at(-1), '?|status|');
  });
});

describe('findGitInvocations: credential exposures (T5110)', () => {
  const exposures = (command: string, dialect: ShellDialect = 'bash'): (string | undefined)[] => find(command, dialect).invocations.map((found) => found.exposure);

  it('records a -c or --config-env setting that may expose a credential, and none that keeps the connection as configured', () => {
    assert.deepEqual(exposures('git -c http.sslVerify=false push origin feature'), ['-c http.sslVerify=false']);
    assert.deepEqual(exposures('git -c http.https://host/.proxy=http://p:1 fetch'), ['-c http.https://host/.proxy=http://p:1']);
    assert.deepEqual(exposures('git -c credential.helper=store push'), ['-c credential.helper=store']);
    assert.deepEqual(exposures('git --config-env=http.sslVerify=V push'), ['--config-env http.sslVerify=V'], 'its value is only known when it runs');
    assert.deepEqual(exposures('git -c $KEY=x push'), ['-c $KEY=x'], 'a key only known when it runs');
    assert.deepEqual(exposures('git -c http.proxy push'), ['-c http.proxy']);
    assert.deepEqual(
      exposures('git -c http.sslVerify=true push; git -c http.sslVerify push; git -c credential.helper= push; git -c user.name=x push; git push'),
      [undefined, undefined, undefined, undefined, undefined],
    );
  });

  it('records a variable git or its shell gets, whatever the value of one set earlier in the shell', () => {
    assert.deepEqual(exposures('GIT_SSL_NO_VERIFY=1 git push'), ['GIT_SSL_NO_VERIFY=1']);
    assert.deepEqual(exposures('GIT_TRACE_CURL=1 git fetch; GIT_TRACE_CURL=0 git fetch'), ['GIT_TRACE_CURL=1', undefined]);
    assert.deepEqual(exposures('export HTTPS_PROXY=http://p:1; git status; git push'), ['HTTPS_PROXY set in its shell', 'HTTPS_PROXY set in its shell']);
    assert.deepEqual(exposures('$env:GIT_SSL_NO_VERIFY = 1; git push', 'powershell'), ['GIT_SSL_NO_VERIFY set in its shell']);
    assert.deepEqual(exposures('GIT_SSL_NO_VERIFY=1 bash -c "git push"'), ['GIT_SSL_NO_VERIFY=1'], 'a shell inherits it');
    assert.deepEqual(exposures('git -c http.sslVerify=false sp'), ['-c http.sslVerify=false'], 'a shell alias stands for the git it runs');
    assert.deepEqual(exposures('HTTPS_PROXY= git push; GIT_TRACE_REDACT=1 git push'), [undefined, undefined]);
  });
});
