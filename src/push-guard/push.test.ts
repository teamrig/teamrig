import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PushToProtected } from '../config/types.ts';
import type { GitRead } from '../core/git-run.ts';
import { DASH_QUOTES, NOTHING_QUOTES } from '../testing/ansi-c-quotes.ts';
import { GIT_CLI } from './git.ts';
import type { ConfigValue } from './invocations.ts';
import {
  decisionReason,
  doubtReason,
  evaluatePushes,
  leasedReason,
  type GuardContext,
  type ProtectedPush,
  type PushDecision,
  type RepoState,
} from './push.ts';
import type { ShellDialect } from './tokenizer.ts';

/** A resolved start folder, as the hook gives one. */
const CWD = resolve('/work/app');
const HOME = '/u';

interface RepoFake {
  readonly branch?: string;
  readonly pushTarget?: string;
  /** Git config values by key, such as `alias.p` or `push.default`. */
  readonly config?: Readonly<Record<string, string>>;
  /** Keys git fails to read. */
  readonly unreadable?: readonly string[];
  /** The reads git gives no answer to, as a git that did not start or was stopped (T3384). */
  readonly unanswered?: readonly ('branch' | 'pushTarget')[];
  /** Whether the repo has an `origin` remote with a url, as a clone has; true unless a spec says otherwise. */
  readonly origin?: boolean;
}

/** What a read git did not answer gives: which read, and why. */
const UNANSWERED = 'git symbolic-ref --short -q HEAD in /work/app did not answer: stopped by SIGTERM';

function fakeRepo({ branch = 'feature', pushTarget, config = {}, unreadable = [], unanswered = [], origin = true }: RepoFake = {}) {
  const values: Readonly<Record<string, string>> = origin ? { 'remote.origin.url': 'https://example.test/app.git', ...config } : config;
  const read = (name: 'branch' | 'pushTarget', value: string | undefined): GitRead<string | undefined> => (unanswered.includes(name) ? { ok: false, reason: UNANSWERED } : { ok: true, value });
  return {
    branch: mock.fn((_dir: string): GitRead<string | undefined> => read('branch', branch)),
    head: mock.fn((_dir: string): string | undefined => undefined),
    pushTarget: mock.fn((_dir: string, _branch?: string): GitRead<string | undefined> => read('pushTarget', pushTarget)),
    config: mock.fn((_dir: string, key: string): ConfigValue => {
      if (unreadable.includes(key)) {
        return { kind: 'unreadable', reason: 'git exited 3: fatal: bad config' };
      }
      const value = values[key];
      return value === undefined ? { kind: 'unset' } : { kind: 'set', value };
    }),
  } satisfies RepoState;
}

interface JudgeOptions extends RepoFake {
  readonly dialect?: ShellDialect;
  readonly cwd?: string;
  readonly protectedBranches?: readonly string[];
  readonly pushToProtected?: PushToProtected;
  readonly cdPath?: string;
}

function judge(
  command: string,
  { dialect = 'bash', cwd = CWD, protectedBranches = ['main', 'master'], pushToProtected = 'ask', cdPath, ...state }: JudgeOptions = {},
) {
  const repo = fakeRepo(state);
  const verdict = evaluatePushes(command, { cwd, home: HOME, dialect, protectedBranches, pushToProtected, repo, cdPath });
  const decision: PushDecision = verdict.decision;
  const protectedPush: ProtectedPush | undefined = verdict.protectedPush;
  return { decision, doubt: verdict.doubt, protectedPush, updates: verdict.updates, repo };
}

/** Each row is a command and the decision it must get; a third `doubt` cell marks an ask the guard makes because it cannot read the line. */
type Row = readonly [command: string, decision: PushDecision, doubt?: 'doubt'];

function expectRows(rows: readonly Row[], options: JudgeOptions = {}): void {
  for (const [command, decision, doubt] of rows) {
    const verdict = judge(command, options);
    assert.equal(verdict.decision, decision, command);
    assert.equal(verdict.doubt !== undefined, doubt === 'doubt', `doubt for: ${command}`);
  }
}

/** A push of `branch` after a check that main has not moved, as a ship step writes it. */
function checkedPush(branch: string): string {
  return `W=/w/app; B=${branch}; cd $W && git fetch -q origin && [ "$(git merge-base HEAD origin/main)" = "$(git rev-parse origin/main)" ] && git push -q -u origin $B 2>&1 | grep -E "error|rejected"`;
}

describe('evaluatePushes: the decision', () => {
  it('never reads a heredoc note that mentions a push and main as a push', () => {
    const command = [
      "cat >> notes.md <<'EOF'",
      '- At the peak: main heap 477 + ext 86',
      '- So `git push origin <code branch>` skips the build.',
      'EOF',
    ].join('\n');
    assert.equal(judge(command).decision, 'allow');
  });

  it('treats a branch push chained after fetching main as a branch push', () => {
    assert.equal(judge('git fetch origin main && git rebase origin/main && git push -u origin ops/limits').decision, 'allow');
  });

  it('never reads quoted text or comments as commands', () => {
    assert.equal(judge('git commit -m "git push origin main"').decision, 'allow');
    assert.equal(judge("echo 'push to main later' # git push origin main").decision, 'allow');
  });

  it('asks before an explicit push to a protected branch', () => {
    for (const command of [
      'git push origin main',
      'git push origin HEAD:main',
      'git push origin feature:refs/heads/main',
      'git push origin feature:heads/main',
      'git push origin main~1:main',
      'git push --force-with-lease origin main',
      'cd api && git push origin master',
      'git push --all origin',
    ]) {
      assert.equal(judge(command).decision, 'ask', command);
    }
  });

  it('denies a force-push, mirror or delete of a protected branch', () => {
    for (const command of [
      'git push -f origin main',
      'git push -uf origin main',
      'git push --force origin main',
      'git push origin +main',
      'git push origin :main',
      'git push --delete origin main',
      'git push --mirror origin',
      'git push --all --force origin',
    ]) {
      assert.equal(judge(command).decision, 'deny', command);
    }
  });

  it('returns the strictest decision of a command line', () => {
    assert.equal(judge('git push origin feature; git push -f origin main').decision, 'deny');
    assert.equal(judge('git push origin feature && git push origin main').decision, 'ask');
  });

  it("resolves a bare push's destination from the repository", () => {
    assert.equal(judge('git push', { branch: 'main' }).decision, 'ask');
    assert.equal(judge('git push -f', { branch: 'main' }).decision, 'deny');
    assert.equal(judge('git push', { branch: 'feature' }).decision, 'allow');
    assert.equal(judge('git push', { branch: 'feature', pushTarget: 'origin/main' }).decision, 'ask');
    assert.equal(judge('git push origin HEAD', { branch: 'main' }).decision, 'ask');
  });

  it('asks, naming the read, when git does not answer for the branch or its push target, never reading it as no upstream (T3384)', () => {
    const doubt = `git did not answer a read of where it pushes (${UNANSWERED})`;
    const cases: readonly (readonly ('branch' | 'pushTarget')[])[] = [['branch'], ['pushTarget'], ['branch', 'pushTarget']];
    for (const unanswered of cases) {
      for (const command of ['git push', 'git push -u origin', 'git push origin HEAD', 'git push origin @']) {
        const verdict = judge(command, { branch: 'feature', unanswered });
        const expected = command.includes('HEAD') || command.endsWith('@') ? (unanswered.includes('branch') ? doubt : undefined) : doubt;
        assert.deepEqual([verdict.decision, verdict.doubt], [expected === undefined ? 'allow' : 'ask', expected], `${command} with ${unanswered.join(', ')} unanswered`);
      }
    }
  });

  it('still reads a push of a named branch to its own name, with no read git must answer (T3384)', () => {
    assert.deepEqual(judge('git push origin feature', { unanswered: ['branch', 'pushTarget'] }).decision, 'allow');
  });

  it('reads push.default=matching as a push of every matching branch', () => {
    const config = { 'push.default': ' Matching ' };
    assert.equal(judge('git push', { config }).decision, 'ask');
    assert.equal(judge('git push -f', { config }).decision, 'deny');
  });

  it('never reads a redirection target as a refspec', () => {
    assert.equal(judge('git push origin 2>&1 | tail -5', { branch: 'main' }).decision, 'ask');
    assert.equal(judge('git push origin feature > push.log 2>&1').decision, 'allow');
  });

  it('follows cd, Set-Location, cd ~, git -C, --git-dir and GIT_DIR to the folder a bare push resolves in', () => {
    const viaCd = judge('cd /work/app/api && git push', { branch: 'main', cwd: '/work' });
    assert.equal(viaCd.decision, 'ask');
    assert.equal(viaCd.repo.branch.mock.calls[0]?.arguments[0], resolve('/work', '/work/app/api'));

    const viaDashC = judge('git -C ../site push', { branch: 'main' });
    assert.equal(viaDashC.repo.branch.mock.calls[0]?.arguments[0], resolve(CWD, '../site'));

    const viaHome = judge('cd ~/repo; git push', { branch: 'main' });
    assert.equal(viaHome.repo.branch.mock.calls[0]?.arguments[0], resolve(HOME, 'repo'));

    const viaSetLocation = judge('Set-Location -Path ../ops; git push', { branch: 'main', dialect: 'powershell' });
    assert.equal(viaSetLocation.repo.branch.mock.calls[0]?.arguments[0], resolve(CWD, '../ops'));

    const viaGitDir = judge('git -C sub --git-dir=../x/.git push', { branch: 'main' });
    assert.equal(viaGitDir.repo.branch.mock.calls[0]?.arguments[0], resolve(CWD, 'sub', '../x/.git'));

    const viaEnv = judge('GIT_DIR=../o/.git git -C sub push', { branch: 'main' });
    assert.equal(viaEnv.repo.branch.mock.calls[0]?.arguments[0], resolve(CWD, 'sub', '../o/.git'));
  });

  it('keeps a subshell cd inside the subshell', () => {
    const inside = judge('(cd sub && git push)', { branch: 'main' });
    assert.equal(inside.repo.branch.mock.calls[0]?.arguments[0], resolve(CWD, 'sub'));
    const after = judge('(cd sub); git push', { branch: 'main' });
    assert.equal(after.repo.branch.mock.calls[0]?.arguments[0], resolve(CWD));
  });

  it('allows a dry run and a help page', () => {
    expectRows([
      ['git push --dry-run origin main', 'allow'],
      ['git push -n --force origin main', 'allow'],
      ['git push --dry origin main', 'allow'],
      ['git push --help', 'allow'],
      ['git push -h', 'allow'],
    ]);
  });

  it("protects the team's configured branches only", () => {
    assert.equal(judge('git push origin release', { protectedBranches: ['release'] }).decision, 'ask');
    assert.equal(judge('git push origin main', { protectedBranches: ['release'] }).decision, 'allow');
    assert.equal(judge('git push -f origin main', { protectedBranches: [] }).decision, 'allow');
  });

  it('never asks git about a command line without a git push', () => {
    const { decision, repo } = judge('kubectl get pods; echo pushed to main; npm run push');
    assert.equal(decision, 'allow');
    assert.equal(repo.branch.mock.callCount(), 0);
    assert.equal(repo.pushTarget.mock.callCount(), 0);
    assert.equal(repo.config.mock.callCount(), 0);
  });

  it('skips PowerShell here-strings and keeps backslash paths', () => {
    assert.equal(judge("git commit -m @'\ngit push origin main\n'@", { dialect: 'powershell' }).decision, 'allow');
    assert.equal(judge('git push origin main; Write-Host done', { dialect: 'powershell' }).decision, 'ask');
    assert.equal(judge('& C:\\tools\\git.exe push origin main', { dialect: 'powershell' }).decision, 'ask');
  });

  it('keeps an unterminated heredoc, so it cannot hide a push', () => {
    assert.equal(judge('cat <<EOF\ngit push origin main').decision, 'ask');
    assert.equal(judge('cat <<EOF\n EOF\ngit push origin main').decision, 'ask');
  });

  it('stays quiet on a worktree clean-up whose only push is inside file names or a stored note', () => {
    const link = 'cmd //c mklink //J "$(cygpath -w $W/node_modules)" "$(cygpath -w /w/main/node_modules)"';
    const unlink = 'cmd //c rmdir "$(cygpath -w $W/node_modules)"';
    const note = "cat >> notes.md <<'EOF'\n\nMerged as version 0.7.1 (main was 0.7.0 at push; the branch moved onto it).\nA spec closed meter.ts's gap.\nEOF\necho ok";
    expectRows([
      [`B=topic; W=/w/$B; git -C /w/main worktree add -b $B $W origin/main && ${link} && cd $W && wc -l src/push-guard/*.ts && ls src/push-guard`, 'allow'],
      [`S=/tmp/s; grep -n "local checks" $S/x-local-push.log; W=/w/topic; ${unlink}; ls -la $W | grep node_modules || echo "link gone"`, 'allow'],
      [`W=/w/topic; ${unlink}; test -e $W/node_modules && echo "LINK STILL THERE" || (git -C /w/main worktree remove $W && echo removed); ${note}`, 'allow'],
    ]);
  });

  it('still asks when such a line pushes main, or says push beside what it cannot read', () => {
    const unlink = 'cmd //c rmdir "$(cygpath -w $W/node_modules)"';
    expectRows([
      [`W=/w/topic; ${unlink}; git push origin main`, 'ask'],
      [`W=/w/topic; ${unlink}; echo push`, 'ask', 'doubt'],
      [`W=/w/topic; ${unlink}; cat >> notes.md <<EOF\n$(git push origin main)\nEOF`, 'ask'],
    ]);
  });

  it('runs a heredoc or here-string a shell reads, and asks about a push in it', () => {
    expectRows([
      ['cat <<EOF | bash\ngit push origin main\nEOF', 'ask'],
      ["cat <<'EOF' | sh -s\ngit push -f origin main\nEOF", 'deny'],
      ["bash <<'EOF'\ngit push origin main\nEOF", 'ask'],
      ['bash <<< "git push origin main"', 'ask'],
      ["bash -c @'\ngit push origin main\n'@", 'ask'],
      ["pwsh -Command - <<'EOF'\ngit push origin main\nEOF", 'ask'],
      ['cat <<EOF | tee x | bash\ngit push origin main\nEOF', 'ask', 'doubt'],
      ['cat > /dev/stdout <<EOF | bash\ngit push origin main\nEOF', 'ask', 'doubt'],
      ["bash <<'EOF'\ngit push origin feature\nEOF", 'allow'],
    ]);
    assert.equal(judge("@'\ngit push origin main\n'@ | pwsh -Command -", { dialect: 'powershell' }).decision, 'ask');
  });
});

describe('evaluatePushes: where a push hides', () => {
  it('asks about a push held in quoted text, which bash runs if an expansion reads the text again', () => {
    expectRows([
      ["x='$(git push origin main)'; echo ${x@P}", 'ask', 'doubt'],
      ["x='a[$(git push -f origin main)]'; echo $((x))", 'ask', 'doubt'],
      ["x='$(git push origin main) $('; echo ${x@P}", 'ask', 'doubt'],
      [`x='${'$('.repeat(20)}git push origin main${')'.repeat(20)}'; echo \${x@P}`, 'ask', 'doubt'],
      ["git commit -m 'run $(git log -1) first'", 'allow'],
      ["bash -c 'echo $(git push origin feature)'", 'allow'],
      ["bash -c 'echo ${1@P}' _ '$(git push origin main)'", 'ask', 'doubt'],
      [`grep -n "^##\\|push(\\\`##\\|'## " src/push-guard/push.ts`, 'allow'],
    ]);
  });

  it('asks about a push held in any word, but reads a plain argument of another program as data (#1471)', () => {
    expectRows([
      ["perl -pe 's/`bash`/x/' f && git push origin feature", 'allow'],
      ["perl -e 'print `git push origin main`'", 'ask', 'doubt'],
      ["read 'a[$(git push origin main)]'", 'ask', 'doubt'],
      ["PS4='$(git push origin main)' bash -xc true", 'ask', 'doubt'],
      ["echo '$(git push origin main)' > run.sh", 'ask', 'doubt'],
      ["sed -i 's/x/$(git push origin main)/' run.sh", 'ask', 'doubt'],
      ["perl -pe 's/`bash`/x/' f > run.sh && git push origin feature", 'ask', 'doubt'],
    ]);
    // An alias push held in quoted text asks too, though no word of the line says push.
    expectRows([["x='a[$(git p)]'; echo $((x))", 'ask', 'doubt']], { config: { 'alias.p': 'push origin main' } });
  });

  it("reads a teamrig record command's quoted prose as text it stores, but still its other words and live substitutions (T6785)", () => {
    expectRows([
      ["teamrig set T1 --proof \"the guard asks on x='\\$(git push origin main)' bash -c 'echo \\${x@P}'\"", 'allow'],
      ['teamrig approve T1 --note "ran \\`git push origin main\\` by hand"', 'allow'],
      ["teamrig inbox add --to lead --text 'x=$(git push -f origin main)'", 'allow'],
      ["teamrig add --title 'a' --description '$(git push origin main)'", 'allow'],
      ["teamrig set T1 '$(git push origin main)'", 'ask', 'doubt'],
      ["teamrig queue --what '$(git push origin main)' -- npm test", 'ask', 'doubt'],
      ["teamrig set T1 --note '$(git push origin main)' --session $S", 'ask', 'doubt'],
      ["echo x | xargs teamrig set T1 --note '$(git push origin main)'", 'ask', 'doubt'],
      ["./teamrig set T1 --note '$(git push origin main)'", 'ask', 'doubt'],
      ['teamrig set T1 --note "$(git push origin main)"', 'ask'],
      // Where bash may read the prose again, it is no longer only stored text.
      ["teamrig() { eval \"$4\"; }; teamrig set T1 --note '$(git push origin main)'", 'ask', 'doubt'],
      ["teamrig set T1 --note '$(git push origin main)' | bash", 'ask', 'doubt'],
      ["teamrig set T1 --note '$(git push origin main)' > run.sh", 'ask', 'doubt'],
    ]);
  });

  it("reads a perl one-liner's code as perl: backticks in its strings, patterns and comments are text (#1426)", () => {
    expectRows([
      ["perl -ne 'print if /`git push origin main`/' docs/x.md", 'allow'],
      ["perl -0777 -ne 'print $1 while /`(git push [^`]+)`/g' docs/x.md", 'allow'],
      ["perl -pe 's{`git push`}{`git push -u`}' docs/x.md", 'allow'],
      ["perl -E 'say q{`git push origin main`}'", 'allow'],
      ["perl -e 'my $s = \"`git push`\"; print $s'", 'allow'],
      ["perl -e '# `git push origin main`' -e 'print 1'", 'allow'],
      // Output piped only to programs that read it as text.
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | grep -c git", 'allow'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | head -5 | wc -l", 'allow'],
    ]);
    expectRows([
      // Backticks perl runs as a command, or code inside a string or a replacement, still ask.
      ["perl -e 'print `git push origin main`'", 'ask', 'doubt'],
      ["perl -e 'print \"@{[`git push origin main`]}\"'", 'ask', 'doubt'],
      ["perl -pe 's/x/`git push origin main`/e' f", 'ask', 'doubt'],
      // Output piped on to a program that may run it: an interpreter reading its script on stdin, xargs into perl -e,
      // a shell, or a text reader that hands it on to one.
      ["perl -e 'print \"`git push origin main`\"' | perl", 'ask', 'doubt'],
      ["perl -e 'print \"`git push origin main`\"' | xargs -0 perl -e", 'ask', 'doubt'],
      ["perl -e 'print \"`git push origin main`\"' | sh", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | grep git | sh", 'ask', 'doubt'],
      // Text readers in a brace group hand the text on to what follows the group's `}`.
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | { grep git; } | perl", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | { grep git; head -1; } | sh", 'ask', 'doubt'],
      // Any group or compound on the line: its output may reach a runner where the pipe walk does not look, so a group
      // of text readers with nothing after it that runs the text asks too.
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | { grep git; } | wc -l", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | (perl)", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | ( grep git ) | perl", 'ask', 'doubt'],
      ["( perl -ne 'print if /`git push origin main`/' docs/x.md; ) | perl", 'ask', 'doubt'],
      ["{ perl -ne 'print if /`git push origin main`/' docs/x.md; } | sh", 'ask', 'doubt'],
      ["{ perl -ne 'print if /`git push origin main`/' docs/x.md | grep git; } | perl", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | { { grep git; }; } | perl", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | if grep -q x f; then grep git; fi | perl", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | while read -r l; do echo \"$l\"; done | sh", 'ask', 'doubt'],
      // In a script the line starts, a pipe or a redirection outside the script is not seen, so the perl line asks there.
      ["bash -c \"perl -ne 'print if /\\`git push origin main\\`/' docs/x.md\" | perl", 'ask', 'doubt'],
      ["eval \"perl -ne 'print if /\\`git push origin main\\`/' docs/x.md\" | perl", 'ask', 'doubt'],
      ["bash -c \"perl -ne 'print if /\\`git push origin main\\`/' docs/x.md\" > run.sh", 'ask', 'doubt'],
      ["bash <<'EOF' | perl\nperl -ne 'print if /`git push origin main`/' docs/x.md\nEOF", 'ask', 'doubt'],
      ["{ bash -c \"perl -ne 'print if /\\`git push origin main\\`/' docs/x.md\"; } | perl", 'ask', 'doubt'],
      ["ssh h \"perl -ne 'print if /\\`git push origin main\\`/' docs/x.md\" | perl", 'ask', 'doubt'],
      ["bash -c \"perl -ne 'print if /\\`git push origin main\\`/' docs/x.md\"", 'ask', 'doubt'],
      // A reader named by a path is not taken as the plain reader: it may be any program.
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | ./grep git", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push origin main`/' docs/x.md | /x/grep git", 'ask', 'doubt'],
      // Text written for a later line: an in-place edit, an output redirection.
      ["perl -pi -e 's/`git push`/`git push -u`/' docs/x.md", 'ask', 'doubt'],
      ["perl -ne 'print if /`git push`/' f > run.sh", 'ask', 'doubt'],
      // Code it cannot read: built at run time, a module, a word perl takes as a file or an argument, an alias.
      ["perl -e \"$CODE\" '`git push origin main`'", 'ask', 'doubt'],
      ["perl -Mx -e 'print \"`git push origin main`\"'", 'ask', 'doubt'],
      ["perl -pie 'print \"`git push origin main`\"' f", 'ask', 'doubt'],
      ["perl -ne 'print' '`git push origin main` |'", 'ask', 'doubt'],
      ["perl -e 1 f -e '\"`git push origin main`\"'", 'ask', 'doubt'],
      ["alias perl=eval\nperl -e '\"`git push origin main`\"'", 'ask', 'doubt'],
    ]);
  });

  it('asks about a perl one-liner whose code runs a command that names a push (#1426)', () => {
    expectRows([
      ["perl -e 'system(\"git push origin main\")'", 'ask', 'doubt'],
      ["perl -e 'exec \"git\", \"push\", \"origin\", \"main\"'", 'ask', 'doubt'],
      ["perl -e 'print qx{git push origin main}'", 'ask', 'doubt'],
      ["perl -e 'open(my $p, \"|-\", \"git push origin main\")'", 'ask', 'doubt'],
      ["perl -e \"system('git push origin $B')\"", 'ask', 'doubt'],
      ["perl <<'EOF'\nsystem('git push origin main');\nEOF", 'ask', 'doubt'],
      // A command that names no push, and a push in text the code only writes out, still pass.
      ["perl -e 'system(\"make test\")' && git push origin feature", 'allow'],
      ["perl -e 'print \"git push origin main\\n\"'", 'allow'],
    ]);
  });

  it('asks about a perl one-liner whose backticks follow modulo, multiply or a punctuation subscript (#1426)', () => {
    expectRows([
      ["perl -e 'print time % `git push origin main #`'", 'ask', 'doubt'],
      ["perl -e 'print $x{a} *`git push origin main #`'", 'ask', 'doubt'],
      ["perl -e 'print \"$-[`git push origin main`]\"'", 'ask', 'doubt'],
      ["perl -e 'print \"$^W[`git push origin main`]\"'", 'ask', 'doubt'],
      ["perl -ne 'print \"$+{`git push origin main`}\"' f", 'ask', 'doubt'],
      ["perl -E 'say \"$x->@[`git push origin main`]\"'", 'ask', 'doubt'],
      ["perl -E 'say qq{$x->@[`git push origin main`]}'", 'ask', 'doubt'],
      ["perl -e 'print $`, `git push origin main #`'", 'ask', 'doubt'],
    ]);
  });

  it('asks about a perl one-liner that may reach a variable through a name in a string (#1426)', () => {
    expectRows([
      ["perl -e '$x = \"ARGV\"; $x->[0] = \"`git push origin main`|\"; $y = <$x>'", 'ask', 'doubt'],
      ["perl -ne 'BEGIN { $x = \"ARGV\"; $x->[0] = \"`git push origin main`|\" }' f", 'ask', 'doubt'],
      ["perl -e '$h{a} = \"ARGV\"; $h{a}[0] = \"`git push origin main`|\"'", 'ask', 'doubt'],
      // One subscript and its increment stay plain code.
      ["perl -ne '$n{$_}++; print \"`git push origin main`\"' f", 'allow'],
    ]);
  });

  it('asks about a perl one-liner whose backticks stand where perl reads code and a looser reading reads text (#1426)', () => {
    expectRows([
      // A `++` or `--` after a term, so the `/` divides.
      ["perl -e '$x++ /1 . `git push origin main` /1'", 'ask', 'doubt'],
      ["perl -e '$h{a}-- /1 . `git push origin main` /1'", 'ask', 'doubt'],
      // A `<` after a word that takes no argument compares.
      ["perl -e 'print time <q>\">.`git push origin main`.q>\">'", 'ask', 'doubt'],
      // A file pattern interpolates.
      ["perl -e 'my $s = \"`git push origin main`\"; print <@{[eval($s)]}>'", 'ask', 'doubt'],
      // `x` and, without -E, `say` are plain names, after which a `/` divides.
      ["perl -e 'x /1 . `git push origin main` /1'", 'ask', 'doubt'],
      ["perl -e 'say /1 . `git push origin main` /1'", 'ask', 'doubt'],
      // A pattern after a file handle, and after the `x` a number runs into.
      ["perl -e 'print $x /\"/,`git push origin main`,/\"/'", 'ask', 'doubt'],
      ["perl -e 'print 1x/\"/,`git push origin main`,/\"/'", 'ask', 'doubt'],
      // A caret name, a backslash name, a name in a prototype's place and one after a comment.
      ["perl -e '$^[ /1; `git push origin main`; #/'", 'ask', 'doubt'],
      ["perl -e 'print \"$^][`git push origin main`]\"'", 'ask', 'doubt'],
      ["perl -e 'print \"$\\[`git push origin main`]\"'", 'ask', 'doubt'],
      ["perl -e 'sub BEGIN(#){`git push origin main`}'", 'ask', 'doubt'],
      ["perl -e 'package #c\nq; `git push origin main`; #;'", 'ask', 'doubt'],
      // A file handle in a function's parentheses, and a subscript behind an escape perl drops.
      ["perl -e 'print($x /\"/,`git push origin main`,/\"/)'", 'ask', 'doubt'],
      ["perl -e 'print qq{$x\\{`git push origin main`\\}}'", 'ask', 'doubt'],
      // The same tokens beside backticks that stay text.
      ["perl -ne '$x++ / 2; print if m/`git push origin main`/' docs/x.md", 'allow'],
      ["perl -ne '++$n; print \"$n: $_\" if /`git push origin main`/' docs/x.md", 'allow'],
      ["perl -ne 'print if $n-- > 1 and /`git push origin main`/' docs/x.md", 'allow'],
      ["perl -e 'while (<STDIN>) { print if /`git push origin main`/ }'", 'allow'],
      ["perl -e 'print \"-\" x 3, q{`git push origin main`}'", 'allow'],
      ["perl -e 'print 1x3, q{`git push origin main`}'", 'allow'],
    ]);
  });

  it('allows quoted text whose backticks never close, as bash runs nothing there (T2764)', () => {
    expectRows([
      ["printf '%s' 'then `\\`' ; git push origin t1-x", 'allow'],
      ["echo 'x `\\` git push origin main'", 'allow'],
      ["echo 'say `\\`git push\\`` here'", 'ask', 'doubt'],
      ["echo 'the form `git push origin b` asks'", 'ask', 'doubt'],
    ]);
  });

  it("reads git's global options", () => {
    expectRows([
      ['git -C ../other push origin main', 'ask'],
      ['git --git-dir=../x/.git push -f origin main', 'deny'],
      ['git -c color.ui=never push -f origin main', 'deny'],
      ['git --no-pager push origin main', 'ask'],
      ['git --version push', 'allow'],
      ['git -c push.default=current push', 'ask', 'doubt'],
      ['git -c remote.origin.push=refs/heads/feature:refs/heads/main push origin feature', 'ask', 'doubt'],
      ['git -c remote.origin.push=x push origin feature:feature', 'allow'],
      ['git --git-dir="$G" push', 'ask', 'doubt'],
      ['git --git-dir="$G" push origin main', 'ask'],
      ['git --$OPT push', 'ask', 'doubt'],
    ]);
  });

  it('reads every command of a compound line', () => {
    expectRows([
      ['echo a; git push origin main', 'ask'],
      ['true || git push origin main', 'ask'],
      ['git status | git push origin main', 'ask'],
      ['echo a\ngit push origin main', 'ask'],
      ['(cd sub && git push origin main)', 'ask'],
      ['echo $(git push -f origin main)', 'deny'],
      ['echo `git push origin main`', 'ask'],
      ['x=$(git push origin main)', 'ask'],
      ['{ git push origin main; }', 'ask'],
      ['if true; then git push origin main; fi', 'ask'],
      ['for b in x; do git push origin main; done', 'ask'],
      ['case $x in main) git push origin main;; esac', 'ask'],
      ['f() { git push -f origin main; }; f', 'deny'],
      ['! git push origin main', 'ask'],
    ]);
  });

  it('resolves variables past arithmetic that only reads counters the line keeps whole numbers', () => {
    expectRows([
      ['B=feature; n=0; n=$((n + 1)); git push origin "$B"', 'allow'],
      ['B=feature; echo "$((2 * 3))"; git push origin "$B"', 'allow'],
      ['B=feature; echo $((n + 1)); git push origin "$B"', 'ask', 'doubt'],
      ['B=main; n=0; echo $((n)); git push -f origin "$B"', 'deny'],
      ['n=0; echo $((n)); git push -f origin main', 'deny'],
    ]);
  });

  it('reads the substitutions inside ${...} and arithmetic', () => {
    expectRows([
      ['echo $(( $(git push origin main) ))', 'ask'],
      ['echo "$[ `git push -f origin main` ]"', 'deny'],
      ['echo ${B:-$(git push origin main)}', 'ask'],
      ['echo "${B:-$(git push -f origin main)}"', 'deny'],
      ['echo ${A[$(git push origin main)]}', 'ask'],
      ['cat <<EOF\n${B:-`git push origin main`}\nEOF', 'ask'],
      [`echo "\${B:-'}"'$(git push origin main)''}"`, 'ask'],
      ["echo ${B:-'$(git push origin main)'}", 'allow'],
    ]);
  });

  it('sees through variable prefixes and wrappers', () => {
    expectRows([
      ['GIT_TRACE=1 git push origin main', 'ask'],
      ['command git push origin main', 'ask'],
      ['command -v git push', 'allow'],
      ['env GIT_TRACE=1 git push -f origin main', 'deny'],
      ['sudo -u me git push origin main', 'ask'],
      ['nohup git push origin main &', 'ask'],
      ['time git push origin main', 'ask'],
      ['timeout 10 git push -f origin main', 'deny'],
      ['nice -n 5 git push origin main', 'ask'],
      ['exec git push -f origin main', 'deny'],
      ['coproc git push origin main', 'ask'],
      ['jobs -x git push -f origin main', 'deny'],
      ['jobs -l git push origin main', 'allow'],
      ['echo main | xargs git push origin', 'ask', 'doubt'],
    ]);
  });

  it('reads the command teamrig queue and teamrig test run after their --, but not a teamrig note', () => {
    expectRows([
      ['teamrig queue --session po --what "ship it" -- git push origin main', 'ask'],
      ['teamrig test --session po -- git push -f origin main', 'deny'],
      ['teamrig.cmd queue --what x -- teamrig test -- git push origin main', 'ask'],
      ['teamrig queue --what x -- "git push origin main"', 'ask'],
      ['teamrig queue --what x -- git push origin feature', 'allow'],
      ['teamrig add --description "it ran teamrig queue -- git push -f origin main"', 'allow'],
      ['teamrig $SUB -- git push origin main', 'ask', 'doubt'],
    ]);
  });

  it('reads the command teamrig pipeline freeze --while runs after its --, outside the queue', () => {
    expectRows([
      ['teamrig pipeline freeze --while --reason "PC down" -- git push -f origin main', 'deny'],
      ['teamrig pipeline freeze --while --reason x -- "git push origin main"', 'ask'],
      ['teamrig pipeline freeze --while --reason x -- git push origin feature', 'allow'],
      ['teamrig pipeline freeze --while --reason $R -- git push origin main', 'ask', 'doubt'],
      ['teamrig pipeline freeze --to 18:00 --reason "it ran -- git push -f origin main"', 'allow'],
    ]);
  });

  it('asks when a word before the runner command is only known when it runs, as it may start the command (T5346)', () => {
    expectRows([
      ['teamrig queue --what x $D git push origin main', 'ask', 'doubt'],
      ['teamrig test --session po "$D" git push origin main', 'ask', 'doubt'],
      ['teamrig heavy --what $W -- git push origin feature', 'ask', 'doubt'],
      ['teamrig queue --what x -- git push origin $B', 'ask', 'doubt'],
      ['teamrig add --title $T git push origin main', 'allow'],
    ]);
  });

  it('still reads the command under teamrig heavy, the old name of queue, which an older teamrig runs', () => {
    expectRows([
      ['teamrig heavy --session po --what "ship it" -- git push origin main', 'ask'],
      ['teamrig heavy --what x -- git push -f origin main', 'deny'],
      ['teamrig heavy --what x -- git push origin feature', 'allow'],
    ]);
  });

  it('knows git by any name or path', () => {
    expectRows([
      ['git.exe push origin main', 'ask'],
      ['/usr/bin/git push -f origin main', 'deny'],
      ['"C:\\Program Files\\Git\\cmd\\git.exe" push origin main', 'ask'],
      ['git-push origin main', 'ask'],
    ]);
  });

  it('reads the scripts nested shells, eval and heredocs run', () => {
    expectRows([
      ['bash -c "git push origin main"', 'ask'],
      ["sh -c 'cd sub && git push -f origin main'", 'deny'],
      ["bash -lc 'git push origin main'", 'ask'],
      ['eval "git push origin main"', 'ask'],
      ["echo 'git push origin main' | sh", 'ask', 'doubt'],
      ['bash <<EOF\ngit push origin main\nEOF', 'ask'],
      ['cat <<EOF\ngit push origin main\nEOF', 'allow'],
    ]);
  });

  it('reads PowerShell call operators, launchers and pipelines', () => {
    expectRows(
      [
        ['& git push origin main', 'ask'],
        [". git push origin main", 'ask'],
        ["& 'C:\\Program Files\\Git\\cmd\\git.exe' push -f origin main", 'deny'],
        ['cmd /c git push origin main', 'ask'],
        ['cmd.exe /c "git push --force origin main"', 'deny'],
        ["Start-Process git -ArgumentList 'push','origin','main'", 'ask'],
        ["Start-Process -FilePath git -ArgumentList 'push origin main' -Wait", 'ask'],
        ["Invoke-Expression 'git push origin main'", 'ask'],
        ['iex "git push -f origin main"', 'deny'],
        ["'git push origin main' | iex", 'ask', 'doubt'],
        ['pwsh -Command "git push origin main"', 'ask'],
        ['powershell -c "git push -f origin main"', 'deny'],
        ['powershell git push origin main', 'ask'],
        ['$r = git push origin main', 'ask'],
        ['$r=git push origin main', 'ask'],
        ['[void](git push origin main)', 'ask'],
        ['git push origin main 2>&1 | Out-Null', 'ask'],
        ['if ($true) { git push origin main }', 'ask'],
        ["foreach ($b in @('x')) { git push origin main }", 'ask'],
        ['git --% push origin main', 'ask'],
        ['cd ..\\ops; git push', 'allow'],
      ],
      { dialect: 'powershell' },
    );
  });

  it('weighs words 5.1 splits otherwise than pwsh only for a program that may push (T6857)', () => {
    expectRows(
      [
        // A fixed program that runs no git pushes in no reading, whatever its quoted note says.
        [`teamrig set T6847 --status done --note 'proof: the push "went through" fine'`, 'allow'],
        [`teamrig inbox add tr-x 'the "push" landed'`, 'allow'],
        [`git push origin main; teamrig set T1 --note 'the push "went through" fine'`, 'ask'],
        // git, or a program only known when it runs, handed the same split text still asks.
        [`git push origin feat -o 'the push "went through" fine'`, 'ask', 'doubt'],
        [`& $tool set --note 'the push "went through" fine'`, 'ask', 'doubt'],
        ["Invoke-Expression \"teamrig set T1 --note 'a push'`0; git log\"", 'ask', 'doubt'],
      ],
      { dialect: 'powershell' },
    );
  });

  it('reads cmd lines', () => {
    expectRows(
      [
        ['git push origin main', 'ask'],
        ['if exist x (git push origin main) else (echo no)', 'ask'],
        ['start "" git push origin main', 'ask'],
        ['git push %ARGS%', 'ask', 'doubt'],
      ],
      { dialect: 'cmd' },
    );
    const moved = judge('cd /d D:\\x && git push', { dialect: 'cmd', branch: 'main' });
    assert.equal(moved.decision, 'ask');
    assert.equal(moved.repo.branch.mock.calls[0]?.arguments[0], 'D:\\x');
  });

  it('expands git aliases from config, -c options and an earlier git config in the line', () => {
    const config = {
      'alias.p': 'push origin main',
      'alias.pf': 'push -f origin main',
      'alias.sp': '!git push origin main',
      'alias.loop': 'loop',
      'alias.fwd': 'p',
    };
    expectRows(
      [
        ['git p', 'ask'],
        ['git pf', 'deny'],
        ['git sp', 'ask'],
        ['git fwd', 'ask'],
        ['git loop', 'ask', 'doubt'],
        ['git broken', 'ask', 'doubt'],
        ['git foo origin main', 'allow'],
        ["git -c alias.q='push origin main' q", 'ask'],
        ['git -c alias.q="$X" q', 'allow'],
        ['git -c alias.q="$X push" q', 'ask', 'doubt'],
        ["git config alias.ship 'push -f origin main' && git ship", 'deny'],
        ['git -C "$D" foo', 'allow'],
      ],
      { config, unreadable: ['alias.broken'] },
    );
  });

  it('follows branch changes earlier in the line', () => {
    expectRows([
      ['git checkout main && git push', 'ask'],
      ['git switch -c hotfix && git push', 'allow'],
      ['git switch main && git push -f', 'deny'],
      ['git checkout main && git push origin HEAD', 'ask'],
      ['git checkout -- main && git push', 'allow'],
      ['git checkout feature-x && git push', 'ask', 'doubt'],
      ['git -C sub checkout main && git push', 'ask', 'doubt'],
    ]);
  });

  it("forgets a branch change a package runner's shell line makes when its readings differ, as only one of them runs", () => {
    expectRows([
      // cmd reads ma^in as main, bash and PowerShell keep the caret: which branch HEAD names after it is not known.
      ['npx -c "git checkout ma^in" && git push origin HEAD', 'ask', 'doubt'],
      ['npx -c "git switch -c hotfix" && git push', 'allow'],
      ['npx -c "git checkout main" && git push origin HEAD', 'ask'],
    ]);
  });

  it('reads the commands git itself runs', () => {
    expectRows([
      ["git submodule foreach 'git push origin main'", 'ask'],
      ["git rebase -x 'git push -f origin main' main", 'deny'],
      ['git bisect run git push origin main', 'ask'],
      ["git filter-branch --tree-filter 'git push origin main' HEAD", 'ask'],
    ]);
  });

  it('reads other push commands and refspec forms', () => {
    expectRows([
      ['git send-pack origin', 'ask'],
      ['git send-pack --force origin main', 'deny'],
      ['git subtree push --prefix=dist origin main', 'ask'],
      ['git push origin tag v1', 'allow'],
      ["git push origin 'refs/heads/*:refs/heads/*'", 'ask'],
      ["git push --prune origin 'refs/heads/*:refs/heads/*'", 'deny'],
      ["git push origin 'feature:ma*'", 'ask'],
      ['git push origin feature:ma*', 'ask', 'doubt'],
      ['git push origin :', 'ask'],
      ['git push origin +:', 'deny'],
      ['git push --mirr origin', 'deny'],
      ['git push --force --no-force origin main', 'ask'],
      ['git push -o ci.skip origin main', 'ask'],
      ['git push -oci.skip origin feature', 'allow'],
      ['git push -f origin feature', 'allow'],
      ['git push origin @:main', 'ask'],
      ['git push origin HEAD:refs/heads/main', 'ask'],
      ['git push origin $(git branch --show-current)', 'allow'],
    ]);
  });

  it('reads a variable set to a literal earlier in the line as that literal', () => {
    expectRows([
      ['B=feat; git push -u origin $B', 'allow'],
      ['B=feat && git push origin "$B"', 'allow'],
      ['export B=feat; git push origin ${B}', 'allow'],
      ["B='feat'\ngit push origin $B", 'allow'],
      ['B="feat"; git push origin HEAD:refs/heads/$B', 'allow'],
      ['cd sub && B=feat && git push origin $B', 'allow'],
      ['B=feat; git push origin $B 2>&1 | tail -5', 'allow'],
      ['B=feat; bash -c "git push origin $B"', 'allow'],
      ['(B=feat; git push origin $B)', 'allow'],
      ['B=main; git push origin $B', 'ask'],
      ['B=feat; git push origin $B:main', 'ask'],
      ['B=main; git push -f origin $B', 'deny'],
      ['B=+main; git push origin $B', 'deny'],
      ['D=sub; cd $D && git push', 'allow'],
      [checkedPush('topic'), 'allow'],
      [checkedPush('main'), 'ask'],
    ]);
  });

  it("reads $HOME and a value's leading ~ as the home folder in the line's own shell, not in a script it starts", () => {
    expectRows([
      ['TR=~/x/bin/teamrig; $TR set T1 --note "push later"', 'allow'],
      ['G=~/bin/git; $G push origin feat', 'allow'],
      ['G=~/bin/git; $G push origin main', 'ask'],
      ['$HOME/bin/git push -f origin main', 'deny'],
      ['HOME=/h; $HOME/bin/git push origin main', 'ask'],
      ["bash -c '$HOME/bin/git push origin feat'", 'ask', 'doubt'],
      ["HOME=/h bash -c 'G=~/git; $G push origin feat'", 'ask', 'doubt'],
    ]);
  });

  it('keeps quoted text and heredoc bodies from hiding a binding', () => {
    expectRows([
      ["B=feat; echo '((x<<2))' \"<<EOF\"; git push origin $B", 'allow'],
      ['B=feat; cat <<EOF\nnote\nEOF\ngit push origin $B', 'allow'],
      ["B=main; echo '((x<<2))' \"<<EOF\"; git push origin $B", 'ask'],
      ['B=main; cat <<EOF\nnote\nEOF\ngit push origin $B', 'ask'],
      ['cat <<$D\nB=feat\n$D\ngit push origin $B', 'ask', 'doubt'],
    ]);
  });

  it('reads a program and arguments a variable holds as the words bash splits them into', () => {
    expectRows([
      ['G="git -C /w"; $G push origin main', 'ask'],
      ['X="git push"; $X origin main', 'ask'],
      ['X="git push -f"; $X origin main', 'deny'],
      ['A="origin main"; git push $A', 'ask'],
      ['P=git; $P push origin main', 'ask'],
      ['X="git push"; $X origin topic', 'allow'],
      ['A="origin topic"; git push $A', 'allow'],
      ['P="node probe.ts"; $P "$l"', 'allow'],
      [
        'S=/tmp/s; C=~/tools/cli.ts; W=/work/t; H="node --disable-warning=ExperimentalWarning $C queue --session s"\n' +
          '$H --what "push topic" --max-minutes 20 -- git -C $W push -u origin topic > $S/x.log 2>&1; echo push=$?; grep -E "error" $S/x.log',
        'allow',
      ],
      ['H="$G push"; $H origin main', 'ask', 'doubt'],
      ['X="git push"; $X origin $B', 'ask', 'doubt'],
      ['P="export B=main"; B=topic; $P; git push origin $B', 'ask', 'doubt'],
    ]);
  });

  it('reads a heredoc written to a file a variable names as stored, like one written to a path spelled out', () => {
    const run = 'node $S/x.cjs && T=/p/bin/teamrig && $T test -- node --test x; $T test -- tsc';
    expectRows([
      [`S=/s; cat > $S/x.cjs <<'EOF'\nedit('the push labels');\nEOF\n${run}`, 'allow'],
      [`S=/s; cat > /s/x.cjs <<'EOF'\nedit('the push labels');\nEOF\n${run}`, 'allow'],
      // A device target may lead back to a pipe, so its body still counts; past a failed `node`, $T is what the shell inherited.
      [`D=/dev/stdout; cat > $D <<'EOF'\nedit('the push labels');\nEOF\n${run}`, 'ask', 'doubt'],
      [`S=/s; cat > $S/x.cjs <<'EOF'\nconst a = 1;\nEOF\n${run}; $T push`, 'ask', 'doubt'],
    ]);
  });

  it('runs a probe loop through a program variable quietly, unless the binding may not have run', () => {
    const loop = `for l in 'a > out' $'cat <<EOF\\ngit push origin main\\nEOF' $'((x<<2))\\ngit push'; do echo "== $l"; $P "$l"; done; $P $'x' powershell`;
    expectRows([
      [`P="node probe.ts"\n${loop}`, 'allow'],
      [`cd /work || exit; P="node probe.ts"\n${loop}`, 'allow'],
      [`cd /work\nP="node probe.ts"; ${loop}`, 'allow'],
      [`cd /work && P="node probe.ts"\n${loop}`, 'ask', 'doubt'],
      ['P="git push"; for b in x; do $P origin main; done', 'ask'],
      ['for b in main; do git push origin $b; done', 'ask'],
      ['for b in feat-a feat-b; do git push origin --delete $b; done', 'allow'],
      ['for b in feat-a main; do git push origin --delete $b; done', 'deny'],
      ['B=main; for x in a; do git push origin $B; done', 'ask'],
    ]);
  });

  it('reads a function body with the bindings made before its definition (T3148)', () => {
    expectRows([
      ['G="git -C /r"; f(){ $G rev-parse $1; }; ap(){ teamrig approve "$@"; }; ap T1 "Head $(f abc): ok"', 'allow'],
      ['G=git; f(){ $G push origin feat; }; f', 'allow'],
      ['G=git; f(){ $G push origin main; }; f', 'ask'],
      ['G=git; f(){ $G push -f origin main; }; f', 'deny'],
      ['f(){ $G push origin feat; }; G=git; f', 'ask', 'doubt'],
      ['G=git; f(){ $G push origin feat; }; eval "$X"; f', 'ask', 'doubt'],
      ['for b in feat; do f() { git push origin "$b"; }; done; read -r b <<< main; f', 'ask', 'doubt'],
    ]);
  });

  it('leaves a function body unresolved when a call of it may carry a prefix assignment, through any wrapper (T7064 G1)', () => {
    const define = 'B=feat; f() { git push origin $B; }; ';
    expectRows([
      [`${define}B=main f`, 'ask', 'doubt'],
      [`${define}B=main \\f`, 'ask', 'doubt'],
      [`${define}! B=main f`, 'ask', 'doubt'],
      [`${define}B=main eval f`, 'ask', 'doubt'],
      [`${define}B=main builtin eval f`, 'ask', 'doubt'],
      [`${define}B=main command eval f`, 'ask', 'doubt'],
      [`${define}B=main builtin builtin eval f`, 'ask', 'doubt'],
      [`${define}B=main eval 'f'`, 'ask', 'doubt'],
      [`${define}B=main eval "f"`, 'ask', 'doubt'],
      [`${define}B=main . /dev/stdin <<< f`, 'ask', 'doubt'],
      [`${define}B=main source /dev/stdin <<< f`, 'ask', 'doubt'],
      [`${define}B=main time f`, 'ask', 'doubt'],
      [`${define}time B=main f`, 'ask', 'doubt'],
      [`${define}g() { f; }; B=main eval g`, 'ask', 'doubt'],
      // No prefix: the body reads the binding made before its definition.
      [`${define}eval f`, 'allow'],
      [`${define}f`, 'allow'],
    ]);
  });

  it('reads past a ${...} that only reads, on one line or across several', () => {
    const script = [
      'cd /w; T="node main.js"',
      `$T set x1 --session a --status in-progress --note "reopened: false ask; for x in 'a|push'; do \\$T set ...; done asks"`,
      'for r in "a|b"; do R=/p/${r%%|*}; git -C $R fetch -q origin; done',
    ].join('\n');
    expectRows([
      ['T="node main.js"; for x in "a|no false push prompt"; do $T set ${x%%|*} --evidence "${x#*|}"; done', 'allow'],
      [script, 'allow'],
      ['T="node main.js"\nfor x in "a|b"; do\n  $T set ${x%%|*} --note "${x#*|} push"\ndone', 'allow'],
      ['T=git; for x in a; do $T push origin main; done', 'ask'],
      ['T=git; B=main; echo ${B%%|*} ${#B}; $T push origin $B', 'ask'],
      ['T=git; for x in "a|b"; do $T push origin ${x%%|*}; done', 'ask', 'doubt'],
      ['T="node main.js"; : ${T:=git}; $T push origin main', 'ask', 'doubt'],
    ]);
  });

  it('follows the line bindings into a loop, an if and a { } group, and never one made inside them', () => {
    expectRows([
      ['T="node main.js"; if true; then $T set x1 --evidence push; fi', 'allow'],
      ['T="node main.js"; if ! a; then :; elif b; then $T set push; else { $T set push; }; fi', 'allow'],
      ['T="node main.js"; while false; do $T set push; done; until true; do $T set push; done', 'allow'],
      ['T=git; if c; then $T push origin main; fi', 'ask'],
      ['T=git; while c; do { $T push origin main; }; done', 'ask'],
      ['T=echo; if c; then T=git; fi; $T push origin main', 'ask', 'doubt'],
      ['T=echo; while c; do $T push origin main; T=git; done', 'ask', 'doubt'],
      ['for p in git; do $p push origin main; done', 'ask', 'doubt'],
      ['T=echo; "if" c; then T=git; fi; $T push origin main', 'ask', 'doubt'],
    ]);
  });

  it('follows the line bindings into the subshells started after them, and never one made inside them', () => {
    expectRows([
      ['T="node main.js"; (cd sub && $T set x1 --evidence push)', 'allow'],
      ['T="node main.js"; (cd sub); $T set x1 --evidence push', 'allow'],
      ['T="node main.js"; echo "$($T set x1 --evidence push)"', 'allow'],
      ['T=git; (cd sub && $T push origin main)', 'ask'],
      ['T=git; echo "$($T push origin main)"', 'ask'],
      ['T=echo; (T=git; $T push origin main)', 'ask', 'doubt'],
      ['T=echo; (T=git); $T push origin main', 'ask', 'doubt'],
      ['T=git & ($T push origin main)', 'ask', 'doubt'],
    ]);
  });
});

describe('evaluatePushes: a branch named alone', () => {
  /** A worktree branch cut from origin/main under `push.default` upstream: git sends `git push origin t1-x` to main. */
  const UPSTREAM_MAIN = { 'push.default': 'upstream', 'branch.t1-x.merge': 'refs/heads/main' };
  const onBranch = (config: Readonly<Record<string, string>>, unreadable: readonly string[] = []): JudgeOptions => ({ branch: 't1-x', config, unreadable });

  it('asks or denies where push.default upstream maps the branch onto a protected one', () => {
    expectRows(
      [
        ['git push origin t1-x', 'ask'],
        ['git push -u origin t1-x', 'ask'],
        ['git push origin refs/heads/t1-x', 'ask'],
        ['git push origin heads/t1-x', 'ask'],
        ['git push origin "$(git branch --show-current)"', 'ask'],
        ['git push -f origin t1-x', 'deny'],
        ['git push --force origin t1-x', 'deny'],
      ],
      onBranch(UPSTREAM_MAIN),
    );
    expectRows([['git push origin t1-x', 'ask']], onBranch({ 'push.default': 'tracking', 'branch.t1-x.merge': 'main' }));
  });

  it('names the protected branch the mapped push updates, and the ref it sends', () => {
    const verdict = judge('git push origin t1-x', onBranch(UPSTREAM_MAIN));
    assert.deepEqual(verdict.updates, [{ dir: CWD, base: 'origin/main', source: 't1-x' }]);
    assert.equal(verdict.protectedPush, 'normal');
  });

  it('allows the refspecs git does not map: a full refspec, a forced one, HEAD, a delete, a tag, send-pack and subtree push', () => {
    expectRows(
      [
        ['git push origin t1-x:t1-x', 'allow'],
        ['git push origin +t1-x', 'allow'],
        ['git push origin HEAD', 'allow'],
        ['git push --delete origin t1-x', 'allow'],
        ['git push origin tag t1-x', 'allow'],
        ['git send-pack origin t1-x', 'allow'],
        ['git subtree push --prefix=dist origin t1-x', 'allow'],
      ],
      onBranch(UPSTREAM_MAIN),
    );
  });

  it('allows the branch where git sends it to its own name', () => {
    expectRows(
      [
        ['git push origin t1-x', 'allow'],
        ['git branch t1-x origin/main && git push origin t1-x', 'allow'],
      ],
      onBranch({ 'push.default': 'simple', 'branch.t1-x.merge': 'refs/heads/main' }),
    );
    expectRows([['git push origin t1-x', 'allow']], onBranch({ 'push.default': 'upstream' }));
    expectRows([['git push origin t1-x', 'allow']], onBranch({ 'remote.fork.push': 'refs/heads/t1-x:refs/heads/main' }));
    // A plain remote add writes no key a named push reads, so the config read before the line still holds.
    expectRows([['git remote add up /x/far.git; git push -q up t1-x t1-x:keep', 'allow']], onBranch({ 'push.default': 'simple' }));
  });

  it('asks in doubt where it cannot read the mapping', () => {
    expectRows([['git push origin t1-x', 'ask', 'doubt']], onBranch({ 'remote.origin.push': 'refs/heads/t1-x:refs/heads/main' }));
    for (const key of ['remote.origin.push', 'push.default', 'branch.t1-x.merge']) {
      expectRows([['git push origin t1-x', 'ask', 'doubt']], onBranch(UPSTREAM_MAIN, [key]));
    }
    expectRows(
      [
        ['git config push.default upstream && git push origin t1-x', 'ask', 'doubt'],
        ['git remote rename up origin && git push origin t1-x', 'ask', 'doubt'],
        ['git remote add --mirror=push up x && git push up t1-x', 'ask', 'doubt'],
        ['git branch t1-x origin/main && git push origin t1-x', 'ask', 'doubt'],
        ['cd "$DIR" && git push origin t1-x', 'ask', 'doubt'],
        ['git push "$R" t1-x', 'ask', 'doubt'],
        ['git -c push.default=simple push origin t1-x', 'ask', 'doubt'],
      ],
      onBranch(UPSTREAM_MAIN),
    );
  });

  it('allows the mapped push under pushToProtected lead, marking it normal', () => {
    const verdict = judge('git push origin t1-x', { ...onBranch(UPSTREAM_MAIN), pushToProtected: 'lead' });
    assert.deepEqual([verdict.decision, verdict.protectedPush, verdict.doubt], ['allow', 'normal', undefined]);
  });
});

describe('evaluatePushes: a Git Bash drive path (T2764)', () => {
  /** A repo git reads only in `dir`, as on a real host: in any other folder every key fails. */
  function repoOnlyIn(dir: string) {
    return { ...fakeRepo({ branch: 't1-x' }), config: mock.fn((at: string, _key: string): ConfigValue => (at === dir ? { kind: 'unset' } : { kind: 'unreadable', reason: 'git exited 3: fatal: bad config' })) } satisfies RepoState;
  }
  const verdictOf = (command: string, cwd: string, home: string, repo: RepoState) =>
    evaluatePushes(command, { cwd, home, dialect: 'bash', protectedBranches: ['main', 'master'], pushToProtected: 'ask', repo });

  it('reads the repo git -C /c/x and --git-dir=/c/x name on a Windows home, as the picker guard tells sessions to write it', () => {
    for (const command of ['git -C /c/x push origin t1-x', 'git -C /c/x push -u origin t1-x 2>&1 | tail -8']) {
      const verdict = verdictOf(command, 'C:\\work', 'C:\\u', repoOnlyIn('C:\\x'));
      assert.deepEqual([verdict.decision, verdict.doubt], ['allow', undefined], command);
    }
    const gitDir = verdictOf('git --git-dir=/c/x/.git push origin t1-x', 'C:\\work', 'C:\\u', repoOnlyIn('C:\\x\\.git'));
    assert.deepEqual([gitDir.decision, gitDir.doubt], ['allow', undefined]);
  });

  it('reads the repo a cd to /c/x leads to on a Windows home, so a branch named alone passes', () => {
    for (const command of ['cd /c/x && git push origin t1-x', 'cd /c/x && git push -u origin t1-x 2>&1 | tail -8', 'env -C /c/x git push origin t1-x']) {
      const verdict = verdictOf(command, 'C:\\work', 'C:\\u', repoOnlyIn('C:\\x'));
      assert.deepEqual([verdict.decision, verdict.doubt], ['allow', undefined], command);
    }
  });
});

describe("evaluatePushes: a remote's mirror setting (T1938)", () => {
  const ORIGIN_MIRRORS = { 'remote.origin.mirror': 'true' };

  it('denies a push with no refspec to a remote that mirrors, as git runs it --mirror --force', () => {
    // Git refuses refspecs on such a remote ("--mirror can't be combined with refspecs"), so a named branch passes.
    expectRows(
      [
        ['git push', 'deny'],
        ['git push -q origin', 'deny'],
        ['git push -u origin', 'deny'],
        ['git checkout main && git push', 'deny'],
        ['git push origin feature', 'allow'],
        ['git push --dry-run', 'allow'],
      ],
      { config: ORIGIN_MIRRORS },
    );
    expectRows([['git push', 'deny']], { config: { ...ORIGIN_MIRRORS, 'push.default': 'matching' } });
  });

  it('reads the remote a bare push picks: pushRemote, then remote.pushDefault, then the branch remote, then origin', () => {
    const backup = { 'remote.backup.mirror': 'yes' };
    expectRows([['git push backup', 'deny'], ['git push', 'allow'], ['git push origin', 'allow']], { config: backup });
    expectRows([['git push', 'deny']], { config: { ...backup, 'branch.feature.pushRemote': 'backup' } });
    expectRows([['git push', 'deny']], { config: { ...backup, 'remote.pushDefault': 'backup' } });
    expectRows([['git push', 'deny']], { config: { ...backup, 'branch.feature.remote': 'backup' } });
    expectRows([['git push', 'allow']], { config: { ...backup, 'branch.feature.pushRemote': 'origin', 'remote.pushDefault': 'backup' } });
  });

  it('asks in doubt about a bare push in a repo with no origin, as git then pushes to its only remote', () => {
    const up = { 'remote.up.url': 'https://example.test/app.git', 'remote.up.mirror': 'true' };
    expectRows([['git push', 'ask', 'doubt'], ['git push up', 'deny'], ['git push up feature', 'allow']], { config: up, origin: false });
    expectRows([['git push', 'deny']], { config: { ...up, 'branch.feature.remote': 'up' }, origin: false });
  });

  it('denies --all and --branches to a remote that mirrors, which git runs --mirror --force as well', () => {
    expectRows(
      [
        ['git push --all', 'deny'],
        ['git push --all origin', 'deny'],
        ['git push --branches origin', 'deny'],
        ['git push --all --dry-run origin', 'allow'],
        ['git push --all "$R"', 'ask'],
        ['git -c remote.origin.mirror=false push --all origin', 'ask'],
        ['git send-pack --all origin', 'ask'],
      ],
      { config: ORIGIN_MIRRORS },
    );
    expectRows([['git push --all origin', 'ask'], ['git push --all backup', 'deny']], { config: { 'remote.backup.mirror': 'on' } });
    expectRows([['git push --all origin', 'ask']], { unreadable: ['remote.origin.mirror'] });
  });

  it('reads the setting as git reads a boolean, and asks in doubt about one it cannot read', () => {
    for (const [value, decision] of [['false', 'allow'], ['0', 'allow'], ['off', 'allow'], ['1', 'deny'], ['On', 'deny']] as const) {
      expectRows([['git push', decision]], { config: { 'remote.origin.mirror': value } });
    }
    expectRows([['git push', 'ask', 'doubt']], { config: { 'remote.origin.mirror': '' } });
    expectRows([['git push', 'ask', 'doubt']], { config: { 'remote.origin.mirror': 'maybe' } });
    expectRows([['git push', 'ask', 'doubt']], { unreadable: ['remote.origin.mirror'] });
    expectRows([['git push', 'ask', 'doubt'], ['git push origin', 'allow']], { unreadable: ['remote.pushDefault'] });
  });

  it('asks in doubt when an earlier command in the line may set it, or moves the branch that picks the remote', () => {
    expectRows([
      ['git config remote.origin.mirror true && git push', 'ask', 'doubt'],
      ['git config remote.origin.mirror true && git push origin', 'ask', 'doubt'],
      ['git -c remote.origin.mirror=true push', 'ask', 'doubt'],
    ]);
    expectRows([['git checkout "$B" && git push', 'ask', 'doubt']], { config: ORIGIN_MIRRORS });
  });

  it('asks in doubt when git does not answer which branch picks the remote of a bare push (T3384)', () => {
    const verdict = judge('git push', { config: ORIGIN_MIRRORS, unanswered: ['branch'] });
    assert.equal(verdict.decision, 'ask');
    assert.match(verdict.doubt ?? '', /git did not answer a read of where it pushes/);
    expectRows([['git push origin', 'deny']], { config: ORIGIN_MIRRORS, unanswered: ['branch'] });
  });
});

describe('evaluatePushes: the fail-safe', () => {
  it('asks about a push it cannot read, and says why', () => {
    expectRows([
      ['git push origin "$BRANCH"', 'ask', 'doubt'],
      ['git push $ARGS', 'ask', 'doubt'],
      ["git push origin 'feature", 'ask', 'doubt'],
      ["git push origin 'main", 'ask'],
      ['$GIT push origin main', 'ask', 'doubt'],
      ['cd "$DIR" && git push', 'ask', 'doubt'],
      ['git -C "$D" push', 'ask', 'doubt'],
      ['GIT_CONFIG_GLOBAL=/tmp/x git push', 'ask', 'doubt'],
      ['GIT_COMMON_DIR=x git push', 'ask', 'doubt'],
    ]);
  });

  it('reads a glob as a word the shell may turn into file names: no softer flag, and a doubt for a remote or refspec', () => {
    expectRows([
      ['git push -n --no-dry-ru? origin main', 'ask'],
      ['git push --dry-run --forc[e] origin main', 'ask'],
      ['git send-pack --dry-run --forc? origin main', 'ask'],
      ['git push origin ma?n', 'ask', 'doubt'],
      ['git push origin m[a]in', 'ask', 'doubt'],
      ['git push o* feature', 'ask', 'doubt'],
      ['git push o*', 'ask', 'doubt'],
      ['git push --prune origin refs/heads/*:refs/heads/*', 'deny'],
      ['git push -n --no-dry-run origin main', 'ask'],
      ["git push -n '--no-dry-ru?' origin main", 'allow'],
      ["git push origin 'ma?n'", 'allow'],
      ['git push origin feature', 'allow'],
    ]);
  });

  it('keeps the doubt of one refspec when another pushes a protected branch, so the line never reads as a normal push', () => {
    expectRows([
      ['git push origin main fe*', 'ask', 'doubt'],
      ['git push origin main "$B"', 'ask', 'doubt'],
      ['git push origin feature main', 'ask'],
    ]);
    const verdict = judge('git push origin main "$B"', { pushToProtected: 'lead' });
    assert.equal(verdict.protectedPush, undefined);
    assert.equal(verdict.decision, 'ask');
  });

  it('asks about a variable it cannot prove holds one literal when the push runs', () => {
    expectRows([
      ['B=feat git push origin $B', 'ask', 'doubt'],
      ['B=$(git rev-parse --abbrev-ref HEAD); git push origin $B', 'ask', 'doubt'],
      ['B=$OTHER; git push origin $B', 'ask', 'doubt'],
      ['B=feat; B=main; git push origin $B', 'ask', 'doubt'],
      ['B=feat; (B=main); git push origin $B', 'ask', 'doubt'],
      ['(B=feat); git push origin $B', 'ask', 'doubt'],
      ['false && B=feat; git push origin $B', 'ask', 'doubt'],
      ['if true; then B=main; fi; B=feat; git push origin $B', 'ask', 'doubt'],
      ['B=feat; source ./set.sh; git push origin $B', 'ask', 'doubt'],
      ['B=feat; eval "B=main"; git push origin $B', 'ask', 'doubt'],
      ['B=feat; read B; git push origin $B', 'ask', 'doubt'],
      ['B=feat; git push origin ${B:-main}', 'ask', 'doubt'],
      ["B=feat; bash -c 'git push origin $B'", 'ask', 'doubt'],
    ]);
    expectRows([["$B = 'feat'; git push origin $B", 'ask', 'doubt']], { dialect: 'powershell' });
  });

  it('treats GIT_DIR or GIT_CONFIG set earlier in the shell as unknown', () => {
    expectRows([
      ['export GIT_DIR=../o/.git; git push', 'ask', 'doubt'],
      ['GIT_DIR=../o/.git; git push', 'ask', 'doubt'],
      ['declare -x GIT_DIR=x && git push origin main', 'ask'],
      ['export GIT_CONFIG_GLOBAL=/tmp/c; git push', 'ask', 'doubt'],
      ['export FOO=1; git push', 'allow'],
    ]);
    expectRows(
      [
        ["$env:GIT_DIR = 'x'; git push", 'ask', 'doubt'],
        ["$env:GIT_DIR='x'; git push", 'ask', 'doubt'],
        ['Set-Item env:GIT_DIR x; git push', 'ask', 'doubt'],
        ['$env:GIT_DIR; git push', 'allow'],
      ],
      { dialect: 'powershell' },
    );
    expectRows(
      [
        ['set GIT_DIR=x && git push', 'ask', 'doubt'],
        ['set "GIT_DIR=x" && git push', 'ask', 'doubt'],
      ],
      { dialect: 'cmd' },
    );
  });

  it('asks about anything else it cannot read only when the line mentions a push', () => {
    expectRows([
      ['eval "$X"', 'allow'],
      ['bash -c "$CMD"', 'allow'],
      ['eval "$X" && echo push', 'ask', 'doubt'],
    ]);
  });

  it('allows everything when no branch is protected, mirrors, matching pushes and doubts included', () => {
    const rows: readonly Row[] = [
      ['git push $ARGS', 'allow'],
      ['git push origin $B', 'allow'],
      ['eval "$X" && echo push', 'allow'],
      ['git push "origin main', 'allow'],
      ['git push --mirror origin', 'allow'],
      ['git push --all -f origin', 'allow'],
      ['git push --all origin', 'allow'],
      ['git push origin :', 'allow'],
      ['git push -f origin main', 'allow'],
      ['git push origin --delete main', 'allow'],
      ['git push origin main', 'allow'],
    ];
    expectRows(rows, { protectedBranches: [] });
    expectRows([['git push', 'allow']], { protectedBranches: [], config: { 'push.default': 'matching' } });
    expectRows([['git push --mirror origin', 'deny'], ['git push --all origin', 'ask'], ['eval "$X" && echo push', 'ask', 'doubt']], { protectedBranches: ['release'] });
  });

  it('prefers a plain ask over a doubt, and sets the doubt only on a doubt-ask', () => {
    const plain = evaluatePushes('git push $ARGS; git push origin main', {
      cwd: CWD,
      home: HOME,
      dialect: 'bash',
      protectedBranches: ['main'],
      pushToProtected: 'ask',
      repo: fakeRepo(),
    });
    assert.equal(plain.decision, 'ask');
    assert.equal('doubt' in plain, false);
    assert.equal(judge('git push $ARGS').doubt, 'its remote is only known when it runs, and may carry refspecs or flags');
  });
});

describe('evaluatePushes: the protected updates', () => {
  const context = (repo: RepoFake = {}): GuardContext => ({
    cwd: CWD,
    home: HOME,
    dialect: 'bash',
    protectedBranches: ['main'],
    pushToProtected: 'ask',
    repo: fakeRepo(repo),
  });

  it('names each protected branch an asked push updates, and the ref it sends', () => {
    assert.deepEqual(evaluatePushes('git push origin feature:main x:dev', context()), {
      decision: 'ask',
      updates: [{ dir: CWD, base: 'origin/main', source: 'feature' }],
      protectedPush: 'normal',
    });
    assert.deepEqual(evaluatePushes('git push upstream HEAD refs/heads/main && git push', context({ branch: 'main' })), {
      decision: 'ask',
      updates: [
        { dir: CWD, base: 'upstream/main', source: 'HEAD' },
        { dir: CWD, base: 'upstream/main', source: 'refs/heads/main' },
        { dir: CWD, base: 'origin/main', source: 'HEAD' },
      ],
      protectedPush: 'normal',
    });
  });

  it('lists the same updates when pushToProtected allows the push', () => {
    assert.deepEqual(evaluatePushes('git push origin feature:main', { ...context(), pushToProtected: 'allow' }), {
      decision: 'allow',
      updates: [{ dir: CWD, base: 'origin/main', source: 'feature' }],
      protectedPush: 'normal',
    });
  });

  it('reads a bare push through its push target, whose remote it keeps', () => {
    const verdict = evaluatePushes('git push', context({ branch: 'feature', pushTarget: 'fork/main' }));
    assert.deepEqual(verdict.updates, [{ dir: CWD, base: 'fork/main', source: 'HEAD' }]);
    assert.deepEqual(evaluatePushes('git push origin', context({ branch: 'feature', pushTarget: 'fork/main' })).updates, [
      { dir: CWD, base: 'origin/main', source: 'HEAD' },
    ]);
  });

  it('sends the branch a checkout earlier in the line moved to', () => {
    assert.deepEqual(evaluatePushes('git checkout main && git push', context()).updates, [{ dir: CWD, base: 'origin/main', source: 'main' }]);
  });

  it('lists nothing for --all, a refusal or a push it allows', () => {
    assert.deepEqual(evaluatePushes('git push --all origin', context()), { decision: 'ask', updates: [], protectedPush: 'normal' });
    assert.deepEqual(evaluatePushes('git push origin main && git push -f origin main', context()), { decision: 'deny', updates: [], reached: ['main', '--force'] });
    assert.deepEqual(evaluatePushes('git push origin feature', context()), { decision: 'allow', updates: [] });
    assert.deepEqual(evaluatePushes('git status', context()), { decision: 'allow', updates: [] });
  });
});

describe('evaluatePushes: pushToProtected', () => {
  const CHOICES: readonly PushToProtected[] = ['ask', 'allow'];

  it('asks about a normal push to a protected branch under ask, and allows it under allow, marking it either way', () => {
    const commands = [
      'git push origin main',
      'git push origin HEAD:main',
      'git push --all origin',
      'git push origin :',
      'cd api && git push origin master',
      'git send-pack origin',
      'git subtree push --prefix=dist origin main',
      'git push --force-with-lease --no-force-with-lease origin main',
      'git push --force-with-lease origin feature && git push origin main',
    ];
    for (const command of commands) {
      for (const choice of CHOICES) {
        const verdict = judge(command, { pushToProtected: choice });
        assert.deepEqual([verdict.decision, verdict.protectedPush, verdict.doubt], [choice, 'normal', undefined], `${choice}: ${command}`);
      }
    }
    for (const choice of CHOICES) {
      assert.equal(judge('git push', { branch: 'main', pushToProtected: choice }).decision, choice);
      assert.equal(judge('git push', { branch: 'main', config: { 'push.default': 'matching' }, pushToProtected: choice }).decision, choice);
    }
  });

  it('keeps refusing a force-push, mirror or delete of a protected branch under either choice', () => {
    const commands = [
      'git push -f origin main',
      'git push origin +main',
      'git push --mirror origin',
      'git push --all -f origin',
      'git push origin --delete main',
      'git push origin :main',
      'git push --force-with-lease origin +main',
      'git push origin main && git push -f origin main',
    ];
    for (const command of commands) {
      for (const choice of CHOICES) {
        const verdict = judge(command, { pushToProtected: choice });
        assert.deepEqual([verdict.decision, verdict.protectedPush], ['deny', undefined], `${choice}: ${command}`);
      }
    }
  });

  it('asks about a --force-with-lease push to a protected branch under either choice', () => {
    const commands = [
      'git push --force-with-lease origin main',
      'git push --force-with-lease=main:abc123 origin main',
      'git push --force-with-lease --all origin',
      'git push origin main && git push --force-with-lease origin master',
      'git push --force-with-lease origin master && git push origin main',
      'git send-pack --force-with-lease origin main',
      'git send-pack --force-with-lease=main origin main',
    ];
    for (const command of commands) {
      for (const choice of CHOICES) {
        const verdict = judge(command, { pushToProtected: choice });
        assert.deepEqual([verdict.decision, verdict.protectedPush, verdict.doubt], ['ask', 'leased', undefined], `${choice}: ${command}`);
      }
    }
    assert.equal(judge('git push --force-with-lease origin feature', { pushToProtected: 'allow' }).decision, 'allow');
  });

  it('still asks in doubt under allow, keeping the updates it can read', () => {
    const doubtful = judge('git push $ARGS', { pushToProtected: 'allow' });
    assert.deepEqual([doubtful.decision, doubtful.protectedPush], ['ask', undefined]);
    assert.ok(doubtful.doubt !== undefined);
    const mixed = judge('git push origin feature:main; git push $ARGS', { pushToProtected: 'allow' });
    assert.deepEqual([mixed.decision, mixed.protectedPush, mixed.updates], ['ask', undefined, [{ dir: CWD, base: 'origin/main', source: 'feature' }]]);
    assert.ok(mixed.doubt !== undefined);
    const asked = judge('git push origin feature:main; git push $ARGS', { pushToProtected: 'ask' });
    assert.deepEqual([asked.decision, asked.protectedPush, asked.doubt], ['ask', 'normal', undefined]);
  });

  it('allows a push to an unprotected branch without marking it', () => {
    for (const choice of CHOICES) {
      const verdict = judge('git push origin feature && git status', { pushToProtected: choice });
      assert.deepEqual([verdict.decision, verdict.protectedPush, verdict.updates], ['allow', undefined, []]);
    }
  });
});

describe("evaluatePushes: $'...' quoting", () => {
  it('reads a branch, a refspec, an option or the command itself behind a string whose value is nothing', () => {
    for (const quote of NOTHING_QUOTES) {
      expectRows([
        [`git push origin ${quote}main`, 'ask'],
        [`git push origin HEAD:${quote}main`, 'ask'],
        [`git push origin ${quote}HEAD:main`, 'ask'],
        [`git push origin ${quote}:main`, 'deny'],
        [`git push origin ${quote}+main`, 'deny'],
        [`git push ${quote}--force origin main`, 'deny'],
        [`git push ${quote}--mirror origin`, 'deny'],
        [`git push origin ${quote}--delete main`, 'deny'],
        [`git ${quote}push origin main`, 'ask'],
        [`${quote}git push origin main`, 'ask'],
        [`git push origin ${quote}feature`, 'allow'],
      ]);
    }
  });

  it('reads an option whose dash, or a command whose letter, only bash spells out', () => {
    for (const dash of DASH_QUOTES) {
      expectRows([
        [`git push ${dash}-force origin main`, 'deny'],
        [`git push ${dash}-mirror origin`, 'deny'],
        [`git push origin ${dash}-delete main`, 'deny'],
      ]);
    }
    expectRows([["git $'\\560'ush origin main", 'ask']]);
  });
});

describe('decisionReason, leasedReason and doubtReason', () => {
  it('names the protected branches', () => {
    assert.match(decisionReason('deny', ['main', 'release']), /^Force-pushing, mirroring or deleting a protected branch \(main, release\) is refused/);
    assert.match(decisionReason('ask', ['main']), /^This push updates a protected branch \(main\)/);
    assert.equal(
      leasedReason(['main', 'master']),
      'This --force-with-lease push may rewrite the history of a protected branch (main, master) while other sessions may be working. Push your own branch instead.',
    );
    assert.equal(
      doubtReason('its folder is only known when it runs', ['main', 'master']),
      'The guard cannot tell whether this command pushes to a protected branch (main, master): its folder is only known when it runs. Write the push out plainly, a branch named and no command built at run time.',
    );
  });
});

describe('evaluatePushes: what a refusal or a doubt hinges on (T7454)', () => {
  const reachedOf = (command: string, state: RepoFake = {}): readonly string[] | undefined =>
    evaluatePushes(command, { cwd: CWD, home: HOME, dialect: 'bash', protectedBranches: ['main', 'master'], pushToProtected: 'ask', repo: fakeRepo(state) }).reached;

  it('names the refspec as written and the flag that makes a push to a protected branch a refusal', () => {
    assert.deepEqual(reachedOf('git push --force origin main'), ['main', '--force']);
    assert.deepEqual(reachedOf('git push origin +HEAD:main'), ['+HEAD:main']);
    assert.deepEqual(reachedOf('git push --delete origin main'), ['main', '--delete']);
  });

  it('names --mirror, and the remote whose mirror setting turns a bare push into one', () => {
    assert.deepEqual(reachedOf('git push --mirror origin'), ['--mirror']);
    assert.deepEqual(reachedOf('git push backup', { config: { 'remote.backup.url': 'https://example.test/b.git', 'remote.backup.mirror': 'true' } }), ['backup']);
  });

  it('names the word only known when it runs, and the folder a git read did not answer for', () => {
    assert.deepEqual(reachedOf('git push origin $REF'), ['$REF']);
    assert.deepEqual(reachedOf('git push $ARGS'), ['$ARGS']);
    assert.deepEqual(reachedOf('git push', { unanswered: ['pushTarget'] }), [CWD]);
  });

  it('names nothing for a push it only asks about or lets through, nor for a doubt with nothing written to name', () => {
    assert.equal(reachedOf('git push origin main'), undefined);
    assert.equal(reachedOf('git push origin feature'), undefined);
    assert.equal(reachedOf('cd "$(mktemp -d)" && git push'), undefined);
  });
});

describe('evaluatePushes in a working folder that does not exist (#3642)', () => {
  it('names the missing working folder instead of spawnSync ENOENT or git did not answer', () => {
    const base = mkdtempSync(join(tmpdir(), 'teamrig-push-missing-'));
    const missing = join(base, 'gone');
    try {
      for (const command of ['git ship', 'git push', 'git push origin', 'git push origin feature', 'git push origin HEAD']) {
        const verdict = evaluatePushes(command, {
          cwd: missing,
          home: HOME,
          dialect: 'bash',
          protectedBranches: ['main', 'master'],
          pushToProtected: 'ask',
          repo: GIT_CLI,
        });
        assert.equal(verdict.decision, 'ask', command);
        assert.ok(verdict.doubt?.includes(`the working folder does not exist: ${missing}`), `${command}: ${verdict.doubt}`);
        assert.doesNotMatch(verdict.doubt ?? '', /ENOENT|spawnSync|did not answer/u, command);
      }
      assert.equal(
        evaluatePushes('git push origin main', { cwd: missing, home: HOME, dialect: 'bash', protectedBranches: ['main'], pushToProtected: 'ask', repo: GIT_CLI }).decision,
        'ask',
      );
      assert.equal(
        evaluatePushes('git status', { cwd: missing, home: HOME, dialect: 'bash', protectedBranches: ['main'], pushToProtected: 'ask', repo: GIT_CLI }).decision,
        'allow',
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('evaluatePushes: a search path for cd', () => {
  it('asks when a push follows a relative cd that the search path may take elsewhere', () => {
    expectRows([
      ['CDPATH=/srv; cd sub; git push origin HEAD', 'ask', 'doubt'],
      ['CDPATH=/srv cd sub; git push origin HEAD', 'ask', 'doubt'],
      ['export CDPATH=/srv && cd sub && git push origin HEAD', 'ask', 'doubt'],
      ['CDPATH=/srv; bash -c "cd sub; git push origin HEAD"', 'ask', 'doubt'],
      ['CDPATH=/srv; if true; then cd sub; fi; git push origin HEAD', 'ask', 'doubt'],
    ]);
  });

  it('asks when the search path reaches the shell a launcher or git starts', () => {
    expectRows([
      ['CDPATH=/srv bash -c "cd sub; git push origin HEAD"', 'ask', 'doubt'],
      ['env CDPATH=/srv bash -c "cd sub; git push origin HEAD"', 'ask', 'doubt'],
      ['CDPATH=/srv eval "cd sub; git push origin HEAD"', 'ask', 'doubt'],
      ['CDPATH=/srv npx -c "cd sub; git push origin HEAD"', 'ask', 'doubt'],
      ['CDPATH=/srv git submodule foreach "cd /abs; cd sub; git push origin HEAD"', 'ask', 'doubt'],
      ['CDPATH=/srv git filter-branch --tree-filter "cd /abs; cd sub; git push origin HEAD"', 'ask', 'doubt'],
      ['CDPATH=/srv git -c "alias.x=!cd sub; git push origin HEAD" x', 'ask', 'doubt'],
    ]);
  });

  it('follows the cd in a shell started with no search path, or with one its cd does not use', () => {
    expectRows([
      ['CDPATH=/srv; CDPATH= bash -c "cd sub; git push origin HEAD"', 'allow'],
      ['CDPATH=/srv bash -c "cd ./sub; git push origin HEAD"', 'allow'],
      ['CDPATH=/srv git status; cd sub; git push origin HEAD', 'allow'],
    ]);
  });

  it('starts with the search path of the environment, in every shell the line starts', () => {
    expectRows(
      [
        ['cd sub; git push origin HEAD', 'ask', 'doubt'],
        ['bash -c "cd sub; git push origin HEAD"', 'ask', 'doubt'],
        ['cd ./sub; git push origin HEAD', 'allow'],
        ['unset CDPATH; cd sub; git push origin HEAD', 'allow'],
        ['CDPATH= cd sub; git push origin HEAD', 'allow'],
        ['git push origin HEAD', 'allow'],
      ],
      { cdPath: '/srv' },
    );
    expectRows([["bash -c 'cd sub; git push origin HEAD'", 'ask', 'doubt'], ['cd sub; git push origin HEAD', 'allow']], { cdPath: '/srv', dialect: 'powershell' });
    expectRows([['cd sub; git push origin HEAD', 'allow']], { cdPath: '.:' });
  });

  it('judges the folder as before where the search path plays no part', () => {
    expectRows([
      ['cd sub; git push origin HEAD', 'allow'],
      ['CDPATH=/srv; cd ./sub; git push origin HEAD', 'allow'],
      ['CDPATH=/srv; cd /abs; git push origin HEAD', 'allow'],
      ['CDPATH=/srv; CDPATH=; cd sub; git push origin HEAD', 'allow'],
      ['CDPATH=/srv; git push origin HEAD', 'allow'],
    ]);
  });
});

describe('evaluatePushes: a folder command in a block', () => {
  it('asks when a push follows a cd that may not have moved its shell', () => {
    expectRows([
      ['if a; then cd sub; fi; git push origin HEAD', 'ask', 'doubt'],
      ['for x in a; do cd sub; git push origin HEAD; done', 'ask', 'doubt'],
      ['{ cd sub; } | a; git push origin HEAD', 'ask', 'doubt'],
      ['if a; then eval "cd sub"; fi; git push origin HEAD', 'ask', 'doubt'],
    ]);
  });

  it('judges the folder where the cd ran if the push does, and where none moved the shell', () => {
    expectRows([
      ['{ cd sub; git push origin HEAD; }', 'allow'],
      ['if cd sub; then git push origin HEAD; fi', 'allow'],
      ['if a; then (cd sub && git push origin HEAD); fi', 'allow'],
      ['if a; then b; fi; git push origin HEAD', 'allow'],
      ['cd sub && git push origin HEAD | b', 'allow'],
    ]);
  });
});

describe('evaluatePushes: a home folder or a last folder the line sets', () => {
  it('asks when a push follows a cd that reads the variable the line set', () => {
    expectRows([
      ['HOME=/srv; cd; git push origin HEAD', 'ask', 'doubt'],
      ['export HOME=/srv && cd ~/x && git push origin HEAD', 'ask', 'doubt'],
      ['HOME=/srv; git -C ~/x push origin HEAD', 'ask', 'doubt'],
      ['HOME=/srv bash -c "cd; git push origin HEAD"', 'ask', 'doubt'],
      ['HOME=/srv eval "cd; git push origin HEAD"', 'ask', 'doubt'],
      ['cd /abs; OLDPWD=/srv; cd -; git push origin HEAD', 'ask', 'doubt'],
    ]);
  });

  it('judges the folder as before where the cd reads neither', () => {
    expectRows([
      ['HOME=/srv; git push origin HEAD', 'allow'],
      ['HOME=/srv; cd sub; git push origin HEAD', 'allow'],
      ['HOME=/srv git status; cd sub; git push origin HEAD', 'allow'],
      ['OLDPWD=/srv; cd /abs; cd -; git push origin HEAD', 'allow'],
    ]);
  });
});

describe('evaluatePushes: a folder variable a PowerShell or cmd line sets for a bash', () => {
  it('asks when the bash pushes after a cd that reads the variable', () => {
    expectRows(
      [
        ["$env:CDPATH = '/srv'; bash -c 'cd sub; git push origin HEAD'", 'ask', 'doubt'],
        ["Set-Item env:CDPATH /srv; bash -c 'cd sub; git push origin HEAD'", 'ask', 'doubt'],
        ["$env:Home = '/srv'; bash -c 'cd; git push origin HEAD'", 'ask', 'doubt'],
      ],
      { dialect: 'powershell' },
    );
    expectRows(
      [
        ['set CDPATH=/srv& bash -c "cd sub; git push origin HEAD"', 'ask', 'doubt'],
        ['set "HOME=/srv" && bash -c "cd ~/x; git push origin HEAD"', 'ask', 'doubt'],
        // The value is not read, so emptying the variable asks too.
        ['set CDPATH=& bash -c "cd sub; git push origin HEAD"', 'ask', 'doubt'],
      ],
      { dialect: 'cmd' },
    );
  });

  it('judges the folder as before where no cd of a bash reads it', () => {
    expectRows(
      [
        ["$env:CDPATH = '/srv'; cd sub; git push origin HEAD", 'allow'],
        ["$env:CDPATH = '/srv'; bash -c 'cd ./sub; git push origin HEAD'", 'allow'],
        ["$env:HOME = '/srv'; bash -c 'cd sub; git push origin HEAD'", 'allow'],
        ["$env:CDPATH; bash -c 'cd sub; git push origin HEAD'", 'allow'],
      ],
      { dialect: 'powershell' },
    );
    expectRows([['set CDPATH=/srv& cd sub& git push origin HEAD', 'allow']], { dialect: 'cmd' });
  });
});

describe('evaluatePushes: an assignment with a subscript in front of the push', () => {
  it('judges the push behind a nested, quoted or spaced subscript', () => {
    for (const prefix of ['a[b[0]]=1', 'a[b[0]]+=1', 'a[1 + 2]=1', 'a["x]"]=1']) {
      expectRows([
        [`${prefix} git push origin main`, 'ask'],
        [`${prefix} git push --force origin main`, 'deny'],
        [`${prefix} git push origin feature`, 'allow'],
        [`${prefix} git status`, 'allow'],
      ]);
    }
    expectRows([['echo a[b[0]]=1', 'allow']]);
  });

  it('asks where the end of the subscript is not among the words of the command', () => {
    expectRows([
      ['a[1 | 2]=1 git push origin main', 'ask', 'doubt'],
      ['a[1 + 2 git push origin main', 'ask', 'doubt'],
      ['a[1 | 2]=1 git status', 'allow'],
    ]);
  });

  it('asks where a hash in the subscript hides the push from the words', () => {
    expectRows([
      ['a[1 # 2]=1 git push origin main', 'ask', 'doubt'],
      ['a[1 # 2]=1 git push --force origin main', 'ask', 'doubt'],
      ['a[1 #]=1 git push origin main', 'ask', 'doubt'],
      ['a[1 #]=1 git push --force origin main', 'ask', 'doubt'],
      ['a[1 # 2]=1 git status', 'allow'],
      ['b=1 # git push origin main', 'allow'],
      ['git status # then git push origin main', 'allow'],
    ]);
  });
});
