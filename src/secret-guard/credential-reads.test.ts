import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGit } from '../core/git-run.ts';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { Location } from '../push-guard/location.ts';
import { assertGrowsLinearly } from '../testing/time-bound.ts';
import { credentialReadFindings, gitWorkTree, NO_SEARCH_START, type SearchStart } from './credential-reads.ts';

/** The checkout the lines start in, as the walker resolves it. */
const CHECKOUT = new Location('C:/w', 'C:/u').dir;

/** How the guard names each credential read in `line`, read in `dialect`, started in a work tree unless `start` says. */
function reads(line: string, dialect: ShellDialect = 'bash', start: SearchStart = { dir: CHECKOUT, home: 'C:/u', inWorkTree: () => true }): string[] {
  const runs = runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect });
  return credentialReadFindings(line, runs, start).map((finding) => (finding.kind === 'credential' ? finding.via : finding.kind));
}

describe('credentialReadFindings', () => {
  it('finds each command that reads a key out of the store, wherever its options stand', () => {
    const cases: readonly (readonly [string, string])[] = [
      ["printf 'protocol=https\\nhost=github.com\\n' | git credential fill", 'git credential fill'],
      ['git -C C:/w credential fill < req.txt', 'git credential fill'],
      ['git credential-manager get', 'git credential-<helper> get'],
      ['C:/Git/mingw64/bin/git-credential-manager.exe get', 'git-credential-<helper> get'],
      ['gh auth token', 'gh auth token'],
      ['gh auth token --hostname github.com', 'gh auth token'],
      ['gh auth status -t', 'gh auth status --show-token'],
      ['gh auth status --show-token=true', 'gh auth status --show-token'],
      ['security find-generic-password -s svc -w', 'security find-*-password'],
      ['security find-internet-password -s github.com', 'security find-*-password'],
      ['security dump-keychain -d', 'security find-*-password'],
      ['secret-tool lookup service svc', 'secret-tool lookup'],
      ['secret-tool search --all service svc', 'secret-tool lookup'],
      ['cmdkey /list', 'cmdkey /list'],
      ['cmdkey /list:git:https://github.com', 'cmdkey /list'],
      ['vaultcmd /listcreds:"Windows Credentials"', 'vaultcmd /listcreds'],
      ['keyring get svc user', 'keyring get'],
    ];
    for (const [line, via] of cases) {
      assert.deepEqual(reads(line), [via], line);
    }
    assert.deepEqual(reads('Get-Secret -Name gh', 'powershell'), ['Get-Secret']);
  });

  it('finds a read whose output is captured or sent away, as holding the key is the harm', () => {
    for (const line of ['T=$(gh auth token) && echo ok', 'gh auth token > t.txt', 'gh auth token | wc -c', 'bash -c "gh auth token"']) {
      assert.deepEqual(reads(line), ['gh auth token'], line);
    }
    assert.deepEqual(reads('$t = gh auth token', 'powershell'), ['gh auth token']);
  });

  it('finds a store API or a teamrig credential name anywhere in the line, inline code and PowerShell types too', () => {
    const cases: readonly (readonly [string, string, ShellDialect])[] = [
      ['Add-Type -MemberDefinition "[DllImport(\\"advapi32\\")] public static extern bool CredReadW(...)"', 'CredRead', 'powershell'],
      ['[CredMan]::CredEnumerate($null)', 'CredRead', 'powershell'],
      ['$v = New-Object Windows.Security.Credentials.PasswordVault', 'PasswordVault', 'powershell'],
      ['Get-StoredCredential -Target x', 'Get-StoredCredential', 'powershell'],
      ['python -c "import keyring; keyring.get_password(\'s\', \'u\')"', 'keyring.get_password', 'bash'],
      ["node -e \"require('keytar').findCredentials('s')\"", 'keytar', 'bash'],
      ['cmdkey /generic:teamrig-gh-acme /user:x /pass', 'teamrig-gh-<owner>', 'powershell'],
      ['node read.mjs TEAMRIG-SHIP-GH', 'teamrig-ship-gh', 'bash'],
    ];
    for (const [line, via, dialect] of cases) {
      assert.deepEqual(reads(line, dialect), [via], line);
    }
  });

  it("finds teamrig's git credential helper asked for a key, under every launcher and with any stdin", () => {
    const cases: readonly (readonly [string, ShellDialect])[] = [
      ['teamrig git-credential get', 'bash'],
      ["printf 'protocol=https\\nhost=github.com\\npath=acme/web\\n' | teamrig git-credential get", 'bash'],
      ['teamrig git-credential get < req.txt', 'bash'],
      ['teamrig.cmd git-credential get', 'powershell'],
      ['C:/u/.teamrig/bin/teamrig.cmd git-credential get', 'bash'],
      ['node C:/u/.claude/plugins/cache/teamrig/teamrig/0.1.0/dist/main.js git-credential get', 'bash'],
      ['node "C:\\Program Files\\teamrig\\dist\\main.js" git-credential get', 'powershell'],
      ["'protocol=https' | teamrig git-credential get", 'powershell'],
      ['teamrig "git-credential" "get"', 'bash'],
      ['TEAMRIG_SESSION=x teamrig GIT-CREDENTIAL GET', 'bash'],
      ['T=$(teamrig git-credential get <<< "host=github.com") && echo ok', 'bash'],
    ];
    for (const [line, dialect] of cases) {
      assert.deepEqual(reads(line, dialect), ['teamrig git-credential get'], line);
    }
  });

  it('lets a line that only names the helper or asks it to store or erase pass', () => {
    for (const line of [
      `git config --local --add credential.https://github.com.helper '!teamrig git-credential'`,
      `git config credential.helper "!node C:/x/dist/main.js git-credential"`,
      'git config --get-all credential.https://github.com.helper',
      'teamrig git-credential store',
      'teamrig git-credential erase',
      'teamrig git-credential --help',
      'grep -rn git-credential-getter src',
      'teamrig git-credentials get',
    ]) {
      assert.deepEqual(reads(line), [], line);
    }
  });

  it('lets a git grep of the repository search for a teamrig credential name, which reads no store (#1469)', () => {
    for (const line of [
      'git grep -n teamrig-gh- -- src',
      'git grep -n -i TEAMRIG-SHIP-GH',
      'git grep -l teamrig-gh- && git grep -c teamrig-ship-gh',
      'git --no-pager grep --cached -e teamrig-gh-',
      'git -P grep -niw -A3 --max-depth=2 --threads 2 -e teamrig-gh- -- src docs',
      'git grep -c --heading teamrig-gh- --and -e -O',
      // A quoted glob reaches git as written, so the guard reads the word git gets.
      "git grep -e 'teamrig-gh-*'",
      'git grep teamrig-gh- -- "*.ts"',
      // A `-C` folder the guard resolves, which git finds a work tree in (#3784).
      'git -C C:/w grep -n teamrig-gh-',
      'git --no-pager -C C:/x -C y grep -n teamrig-gh- && git -C /c/z grep -l teamrig-ship-gh',
    ]) {
      assert.deepEqual(reads(line), [], line);
    }
  });

  it('asks git about each folder a -C leads a search to, once, and names the credential name when one is no work tree (#3784)', () => {
    const line = 'git -C C:/x -C y grep -n teamrig-gh- && git -C /c/z grep -l teamrig-gh- && git -C C:/x/y grep teamrig-gh-';
    const asked: string[] = [];
    const work: SearchStart = { dir: CHECKOUT, home: 'C:/u', inWorkTree: (dir) => (asked.push(dir), true) };
    assert.deepEqual(reads(line, 'bash', work), []);
    assert.deepEqual(asked, ['C:\\x\\y', 'C:\\z'], 'each -C resolved from the one before, a Git Bash /c/z as C:/z');
    const outside: SearchStart = { dir: CHECKOUT, home: 'C:/u', inWorkTree: (dir) => dir !== 'C:\\z' };
    assert.deepEqual(reads(line, 'bash', outside), ['teamrig-gh-<owner>'], 'one -C folder outside any work tree');
    assert.deepEqual(reads('git -C C:/x grep -n teamrig-gh-', 'bash', { dir: undefined, home: 'C:/u', inWorkTree: () => true }), ['teamrig-gh-<owner>'], 'no start folder known');
    assert.deepEqual(reads('git -C C:/x grep -n teamrig-gh-', 'powershell'), [], 'the same search in PowerShell');
  });

  it('names the credential name when the search runs anywhere but the folder the line starts in, which git finds a work tree in', () => {
    const line = 'git grep -n teamrig-gh-';
    for (const moved of [
      `cd C:/x && ${line}`,
      `(cd C:/x; ${line})`,
      `pushd C:/x; ${line}`,
      `cd C:/x; ${line}; cd C:/w`,
      `cd "$X" && ${line}`,
      `${line} && cd C:/x && ${line}`,
      // Any folder or stack move on the line, even one that seems to come back to the start folder.
      `cd C:/w && ${line}`,
      `cd . && ${line}`,
      `pushd C:/x; popd; ${line}`,
      `pushd -n C:/x; popd; ${line}`,
      `pushd -n C:/x; pushd; ${line}`,
      `pushd C:/x; pushd C:/y; popd +1; popd; ${line}`,
      `bash -c 'cd C:/w; ${line}'`,
    ]) {
      assert.deepEqual(reads(moved), ['teamrig-gh-<owner>'], moved);
    }
    for (const moved of [`Push-Location -StackName s C:/x; Pop-Location; ${line}`, `Push-Location C:/x; Pop-Location -StackName s; ${line}`, `Set-Location C:/w; ${line}`]) {
      assert.deepEqual(reads(moved, 'powershell'), ['teamrig-gh-<owner>'], moved);
    }
    assert.deepEqual(reads(line, 'powershell'), [], 'the same search in PowerShell, with no move');
    let asked: string | undefined;
    const outside: SearchStart = { dir: CHECKOUT, home: 'C:/u', inWorkTree: (dir) => ((asked = dir), false) };
    assert.deepEqual(reads(line, 'bash', outside), ['teamrig-gh-<owner>'], 'a start folder outside any work tree');
    assert.equal(asked, CHECKOUT, 'git is asked about the folder the line starts in');
    assert.deepEqual(reads(line, 'bash', NO_SEARCH_START), ['teamrig-gh-<owner>'], 'no start folder known');
    assert.deepEqual(reads(line, 'bash', { dir: undefined, home: 'C:/u', inWorkTree: () => true }), ['teamrig-gh-<owner>'], 'a start folder only known when the line runs');
  });

  it('asks git nothing for a line with no credential name on it', () => {
    const never: SearchStart = { dir: CHECKOUT, home: 'C:/u', inWorkTree: () => assert.fail('git asked') };
    assert.deepEqual(reads('git grep -n token', 'bash', never), []);
    assert.deepEqual(reads('git grep -n keytar', 'bash', never), [], 'a store API needs no work tree to stand aside');
  });

  it('lets a line that only lists or searches files name a store API, which loads no code to call it (#2200)', () => {
    for (const line of [
      'ls -d node_modules/keytar',
      'ls C:/u/AppData/Local/npm-cache/_npx/1a2b/node_modules/keytar',
      'stat node_modules/keytar/package.json',
      'du -sh node_modules/keytar',
      'find node_modules -name keytar -type d',
      'grep -rn keytar src',
      'grep -rn keytar src | head -5',
      'ls node_modules | grep -c keytar',
      'ls -la node_modules/keytar | wc -l',
      'tail -n 20 node_modules/keytar/package.json',
      'git grep -n keytar',
      'git grep keytar',
      'grep -rn CredReadW src',
      'grep -rn "keyring.get_password" src',
      'grep -rln PasswordVault src && grep -rn Get-StoredCredential docs',
    ]) {
      assert.deepEqual(reads(line), [], line);
    }
    for (const line of ['Get-ChildItem node_modules/keytar', 'Test-Path node_modules/keytar', 'gci -Recurse -Filter keytar.node']) {
      assert.deepEqual(reads(line, 'powershell'), [], line);
    }
  });

  it('lets a line that only writes text name a credential or a store API: a spec saved through a here-document, a register note (T6785)', () => {
    for (const line of [
      // Item 4 of security's 12-08 triage: a session's own spec, written through a here-document.
      "cat > src/x.test.ts <<'EOF'\nassert.deepEqual(reads('cmdkey /generic:teamrig-gh-acme'), ['teamrig-gh-<owner>']);\nEOF",
      "cat >> docs/keys.md <<'EOF'\nThe key is saved as teamrig-ship-gh; keytar is not used.\nEOF",
      'printf "%s\\n" teamrig-gh-acme > names.txt',
      'echo teamrig-gh-acme | tee -a names.txt',
      // Item 7: the entry's name inside a quoted register note.
      'teamrig inbox add --to teamrig --text "the key teamrig-gh-acme is saved; keytar stays out"',
      'teamrig set T1 --status verifying --proof "the guard refuses cmdkey /generic:teamrig-gh-acme"',
      'teamrig add --owner tr-guards --text "rename TEAMRIG-SHIP-GH" && teamrig update T2 --note "teamrig-gh-acme"',
    ]) {
      assert.deepEqual(reads(line, 'bash', NO_SEARCH_START), [], line);
    }
    assert.deepEqual(reads("Set-Content -Path names.txt -Value 'teamrig-gh-acme'", 'powershell', NO_SEARCH_START), []);
  });

  it('still names the credential on a text-writing line that opens a file, runs what it wrote, or a command it does not know (T6785)', () => {
    const cases: readonly (readonly [string, readonly string[]])[] = [
      ['cat C:/u/.store/teamrig-gh-acme', ['teamrig-gh-<owner>']],
      ["cat > x.js <<'EOF'\nrequire('keytar').getPassword('teamrig-gh-acme')\nEOF\nnode x.js", ['keytar', 'teamrig-gh-<owner>']],
      ["cat <<'EOF' | bash\ncmdkey /generic:teamrig-gh-acme\nEOF", ['teamrig-gh-<owner>']],
      ['echo teamrig-gh-acme | xargs cmdkey /delete', ['teamrig-gh-<owner>']],
      ['echo teamrig-gh-acme $X', ['teamrig-gh-<owner>']],
      ['teamrig key remove teamrig-gh-acme', ['teamrig-gh-<owner>']],
      ['teamrig inbox read teamrig-gh-acme', ['teamrig-gh-<owner>']],
      ['npx teamrig add --text teamrig-gh-acme', ['teamrig-gh-<owner>']],
      ['teamrig add --text "$(gh auth token) teamrig-gh-acme"', ['gh auth token', 'teamrig-gh-<owner>']],
      ["sed -i 's/x/teamrig-gh-acme/' notes.md", ['teamrig-gh-<owner>']],
    ];
    for (const [line, via] of cases) {
      assert.deepEqual(reads(line, 'bash', NO_SEARCH_START), via, line);
    }
  });

  it('still names a store API on a line that runs code or a program it cannot read', () => {
    const cases: readonly (readonly [string, readonly string[], ShellDialect])[] = [
      ["ls -d node_modules/keytar && node -e \"require(process.argv[1])\" keytar", ['keytar'], 'bash'],
      ['find node_modules -name keytar -exec node {} \\;', ['keytar'], 'bash'],
      ['find node_modules -name keytar -execdir node {} +', ['keytar'], 'bash'],
      ['find node_modules -name keytar -ok node {} \\;', ['keytar'], 'bash'],
      ['find node_modules -name keytar -delete', ['keytar'], 'bash'],
      ['ls $X keytar', ['keytar'], 'bash'],
      ['find node_modules $X keytar', ['keytar'], 'bash'],
      ['LD_PRELOAD=x.so ls node_modules/keytar', ['keytar'], 'bash'],
      ['env LD_PRELOAD=x.so ls node_modules/keytar', ['keytar'], 'bash'],
      ['ls node_modules/keytar | xargs node', ['keytar'], 'bash'],
      ['C:/tools/ls node_modules/keytar', ['keytar'], 'bash'],
      ['./grep keytar src', ['keytar'], 'bash'],
      ['npx grep keytar src', ['keytar'], 'bash'],
      ['ls node_modules/keytar | bash', ['keytar'], 'bash'],
      ['ls node_modules/keytar; bash x.sh', ['keytar'], 'bash'],
      ['rg --pre node keytar src', ['keytar'], 'bash'],
      ["ls() { node -e \"require('keytar')\"; }; ls x", ['keytar'], 'bash'],
      ['grep keytar src; cmdkey /list', ['cmdkey /list', 'keytar'], 'bash'],
      ['ls node_modules/keytar teamrig-gh-acme', ['teamrig-gh-<owner>'], 'bash'],
      ['[CredMan]::CredEnumerate($null)', ['CredRead'], 'powershell'],
      ['Get-ChildItem node_modules; [CredMan]::CredEnumerate($null)', ['CredRead'], 'powershell'],
      ['Get-ChildItem $(New-Object Windows.Security.Credentials.PasswordVault)', ['PasswordVault'], 'powershell'],
      ['Get-ChildItem . | Get-Item -Path { (New-Object Windows.Security.Credentials.PasswordVault).RetrieveAll() }', ['PasswordVault'], 'powershell'],
      ['Get-ChildItem . | ForEach-Object { [CredMan]::CredEnumerate($null) }', ['CredRead'], 'powershell'],
      // A script block bound to a piped parameter runs, whichever lister takes it.
      ['Get-Item . | Get-ChildItem -Path { [CredMan]::CredEnumerate($null) }', ['CredRead'], 'powershell'],
      ['Get-Item . | Test-Path -Path { [CredMan]::CredEnumerate($null) }', ['CredRead'], 'powershell'],
    ];
    for (const [line, via, dialect] of cases) {
      assert.deepEqual(reads(line, dialect), via, line);
    }
  });

  it('still names the credential name when anything but a plain git grep of the repository runs on the line', () => {
    const cases: readonly (readonly [string, readonly string[]])[] = [
      ['git grep -n teamrig-gh- | head', ['teamrig-gh-<owner>']],
      ['git grep teamrig-gh-; cmdkey /generic:teamrig-gh-acme /user:x /pass', ['teamrig-gh-<owner>']],
      ['git grep --no-index teamrig-gh- C:/u', ['teamrig-gh-<owner>']],
      ['git grep -O teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep -nOcat teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep --open-files-in-pager=cat teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git -c core.pager=cat grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git --config-env=core.pager=P grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git log --grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['grep -rn teamrig-ship-gh .', ['teamrig-ship-gh']],
      ['git grep "$(gh auth token)" teamrig-gh-', ['gh auth token', 'teamrig-gh-<owner>']],
      ['GIT_PAGER=less git grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['PAGER=less git -p grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0=less git grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['env GIT_PAGER=less git grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['GIT_PAGER=less; git grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git -p grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git --paginate grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git --namespace x grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep --textconv teamrig-gh-', ['teamrig-gh-<owner>']],
      // git takes any unique prefix of a long option, so each abbreviation of a refused option refuses too.
      ['git grep --open=cat teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep --open-files=cat teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep --open-files-in-pa=cat teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep --textc teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep --textco teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep --no-ind teamrig-gh- C:/u', ['teamrig-gh-<owner>']],
      ['git grep --no-inde teamrig-gh- C:/u', ['teamrig-gh-<owner>']],
      ['git grep --max-depthX teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep -nO teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep --untracked teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git --git-dir=.git --work-tree=/ grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git --work-tree / grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['./git grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['/tmp/git grep teamrig-gh-', ['teamrig-gh-<owner>']],
      ['xargs git grep teamrig-gh- < f', ['teamrig-gh-<owner>']],
      // A `-C` the guard cannot follow: a joined form, an empty folder, one bash or PowerShell expands, one git reads with an option it is no folder for, one that climbs with `..` (T7730).
      ['git -CC:/w grep -n teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git -C w -C .. grep -n teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git -C w/.. grep -n teamrig-gh-', ['teamrig-gh-<owner>']],
      ["git -C '' grep -n teamrig-gh-", ['teamrig-gh-<owner>']],
      ['git -C ~/w grep -n teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git -C $X grep -n teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git -C C:/w -c core.pager=less grep -n teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git -C teamrig-gh-', ['teamrig-gh-<owner>']],
      // A word the shell expands may hold any option, so the allow-list cannot read it.
      ['git grep $X teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep "$X" teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep ${X} teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep teamrig-gh- -- $X', ['teamrig-gh-<owner>']],
      ['git $X grep teamrig-gh-', ['teamrig-gh-<owner>']],
      // An unquoted glob or `~` is rewritten by bash before git sees it, so it may expand to any option too.
      ['git grep * teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep ?n teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep [-]n teamrig-gh-', ['teamrig-gh-<owner>']],
      ['git grep teamrig-gh- -- *', ['teamrig-gh-<owner>']],
      ['git grep teamrig-gh- -- ~', ['teamrig-gh-<owner>']],
      ['git * grep teamrig-gh-', ['teamrig-gh-<owner>']],
    ];
    for (const [line, via] of cases) {
      assert.deepEqual(reads(line), via, line);
    }
  });

  it('names each read once, the commands before the texts', () => {
    assert.deepEqual(reads('gh auth token; cmdkey /list; gh auth token; node x.mjs teamrig-ship-gh'), ['gh auth token', 'cmdkey /list', 'teamrig-ship-gh']);
  });

  it('lets the lines that read no key pass: other subcommands, lookalike programs and names', () => {
    for (const line of [
      'git credential approve',
      'git config --get credential.helper',
      'git credential-manager github list',
      'gh auth status',
      'gh auth login --with-token < t.txt',
      'ghx auth token',
      'security list-keychains',
      'secret-tool store --label=x service svc',
      'cmdkey /add:host /user:u',
      'teamrig who --session teamrig-github',
      'grep -rn tokenName src/issues',
      'echo Credentials',
    ]) {
      assert.deepEqual(reads(line), [], line);
    }
  });

  // The clock covers only the patterns under test: splitting the line into runs costs more than they do (#929), so the
  // line and its runs are made untimed. The line repeats each program a store pattern starts with: a pattern without
  // its `^` then retries its lookahead from every copy, which is quadratic; with the `^` each pattern looks once.
  it('reads a long line in time in proportion to it', () => {
    const lineOf = (copies: number) => {
      const line = `gh ${'gh git git-credential-x security secret-tool cmdkey vaultcmd keyring '.repeat(copies)}x`;
      return { line, runs: runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect: 'bash' }) };
    };
    assertGrowsLinearly(
      'a long line of store programs',
      lineOf,
      ({ line, runs }) => assert.deepEqual(credentialReadFindings(line, runs, NO_SEARCH_START), []),
      { base: 1_250 },
    );
  });
});

describe('gitWorkTree', () => {
  it('answers yes in a work tree and no in a plain folder, whatever repository the environment names', () => {
    const root = mkdtempSync(join(tmpdir(), 'teamrig-work-tree-'));
    const saved = process.env['GIT_DIR'];
    try {
      const tree = join(root, 'tree');
      const plain = join(root, 'plain');
      mkdirSync(tree);
      mkdirSync(plain);
      assert.equal(runGit(tree, ['init', '-q']).status, 0);
      assert.equal(gitWorkTree(tree), true);
      assert.equal(gitWorkTree(plain), false);
      // A git hook's GIT_DIR would make any folder read as that repository's work tree.
      process.env['GIT_DIR'] = join(tree, '.git');
      assert.equal(gitWorkTree(plain), false);
    } finally {
      if (saved === undefined) delete process.env['GIT_DIR'];
      else process.env['GIT_DIR'] = saved;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
