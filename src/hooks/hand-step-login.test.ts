import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loginCallProblem, loginCallsOf, type LoginCall } from './hand-step-login.ts';

const HOME = '/home/someone';
const FENCE = '```';
const block = (lang: string, body: string): string => `${FENCE}${lang}\n${body}\n${FENCE}`;

/** The words of each login call `text` makes as a file of `kind`. */
function wordsOf(text: string, kind: '.ps1' | '.sh' | '.md'): string[] {
  return loginCallsOf(text, kind, HOME).map((call) => call.words);
}

describe('loginCallsOf', () => {
  it('names every gh call in a script, reads and writes alike, in file order', () => {
    const script = ['Write-Host "start"', 'gh api repos/o/n/rulesets', 'gh pr merge 12 --rebase', 'C:\\tools\\gh.exe issue list'].join('\n');
    assert.deepEqual(wordsOf(script, '.ps1'), ['gh api repos/o/n/rulesets', 'gh pr merge 12 --rebase', 'C:\\tools\\gh.exe issue list']);
  });

  it('names each git command that reaches a remote, and passes a local one', () => {
    const script = [
      'git status',
      'git -C /work/app push origin feat/x',
      'git fetch --all',
      'git pull',
      'git clone https://example.com/o/n.git',
      'git ls-remote origin',
      'git remote update',
      'git remote add up https://example.com/o/n.git',
      'git submodule update --init',
      'git log -1',
      'git commit -m "push this"',
    ].join('\n');
    assert.deepEqual(wordsOf(script, '.sh'), [
      'git -C /work/app push origin feat/x',
      'git fetch --all',
      'git pull',
      'git clone https://example.com/o/n.git',
      'git ls-remote origin',
      'git remote update',
      'git submodule update --init',
    ]);
  });

  describe('a remote git call that blanks every credential helper and refuses ssh on its own line (T7375)', () => {
    const BLANK = 'git -c credential.helper= -c protocol.ssh.allow=never';

    it('passes it in a .ps1, a .sh, a fenced block and an inline span, the token then typed at git\'s prompt', () => {
      const push = `${BLANK} -C C:\\work\\app push --force-with-lease=feat/x:abc origin def:refs/heads/feat/x`;
      assert.deepEqual(wordsOf(push, '.ps1'), []);
      assert.deepEqual(wordsOf(`${BLANK} push origin main`, '.sh'), []);
      assert.deepEqual(wordsOf(block('powershell', push), '.md'), []);
      assert.deepEqual(wordsOf(`Type \`${BLANK} ls-remote origin\` once.`, '.md'), []);
      assert.deepEqual(wordsOf('git -c Credential.Helper= -c protocol.ssh.allow=NEVER push origin main', '.sh'), [], 'section, variable and value in any case');
    });

    it('refuses a blank of the helpers alone, as an ssh remote takes the human\'s SSH key', () => {
      assert.deepEqual(wordsOf('git -c credential.helper= push origin main', '.sh'), ['git -c credential.helper= push origin main']);
      assert.deepEqual(wordsOf('git -c protocol.ssh.allow=never push origin main', '.sh'), ['git -c protocol.ssh.allow=never push origin main']);
    });

    it('refuses a later setting that puts a helper or ssh back, or may read one from a file', () => {
      for (const later of [
        '-c credential.helper=manager',
        '-c credential.https://example.com.helper=store',
        '-c protocol.ssh.allow=always',
        '-c include.path=/home/someone/more.gitconfig',
        '-c includeIf.onbranch:main.path=more.gitconfig',
        '--config-env=credential.helper=HELPER',
        '--config-env protocol.ssh.allow=ALLOW',
      ]) {
        const line = `${BLANK} ${later} push origin main`;
        assert.deepEqual(wordsOf(line, '.sh'), [line], later);
      }
    });

    it('passes a helper named before the blank, and a URL-scoped blank after it, as neither adds a helper git keeps', () => {
      assert.deepEqual(wordsOf(`git -c credential.helper=store ${BLANK.slice('git '.length)} push origin main`, '.sh'), []);
      assert.deepEqual(wordsOf(`${BLANK} -c credential.https://example.com.helper= push origin main`, '.sh'), []);
    });

    it('refuses a helper key with no value, a subsection spelled in another case and a word known only when it runs', () => {
      const lines = [
        'git -c credential.helper -c protocol.ssh.allow=never push origin main',
        'git -c credential.helper= -c protocol.SSH.allow=never push origin main',
        `${BLANK} -c "$EXTRA" push origin main`,
        'git -c "credential.helper=$H" -c protocol.ssh.allow=never push origin main',
      ];
      for (const line of lines) {
        assert.equal(wordsOf(line, '.sh').length, 1, line);
      }
    });

    it('reads only the options before the subcommand, and still names a gh call in the same file', () => {
      const late = 'git push -c credential.helper= -c protocol.ssh.allow=never origin main';
      assert.deepEqual(wordsOf(late, '.sh'), [late]);
      assert.deepEqual(wordsOf(`${BLANK} push origin main\ngh pr create --fill`, '.sh'), ['gh pr create --fill']);
    });
  });

  it('follows a call inside a compound line, a pipe and a nested shell, and a gh-like program known only when it runs', () => {
    assert.deepEqual(wordsOf('if true; then gh repo view o/n | head -1; fi', '.sh'), ['gh repo view o/n']);
    assert.deepEqual(wordsOf('bash -c "git push origin main"', '.sh'), ['git push origin main']);
    assert.deepEqual(wordsOf('"$GH" pr merge 7', '.sh'), ['$GH pr merge 7']);
  });

  it('passes a program known only when it runs whose written file name is not gh, and keeps one that may be gh', () => {
    assert.deepEqual(wordsOf('& "$Dir\\restic.exe" version', '.ps1'), []);
    assert.deepEqual(wordsOf('"$D/restic" version', '.sh'), []);
    assert.deepEqual(wordsOf('& "$Dir\\gh.exe" pr merge 7', '.ps1'), ['$Dir\\gh.exe pr merge 7']);
    assert.deepEqual(wordsOf('& "$Dir\\GH.EXE" version', '.ps1'), ['$Dir\\GH.EXE version']);
    assert.deepEqual(wordsOf('"$D/gh" version', '.sh'), ['$D/gh version']);
    assert.deepEqual(wordsOf('& "$Shims\\gh.cmd" version', '.ps1'), ['$Shims\\gh.cmd version']);
    assert.deepEqual(wordsOf('& $GH version', '.ps1'), ['$GH version']);
    assert.deepEqual(wordsOf('"$D/$TOOL" version', '.sh'), ['$D/$TOOL version']);
  });

  it('reads a written file name less the dots and blanks Windows drops, so gh.exe. and gh. stay gh', () => {
    assert.deepEqual(wordsOf('& "$Dir\\gh.exe." pr merge 7', '.ps1'), ['$Dir\\gh.exe. pr merge 7']);
    assert.deepEqual(wordsOf('& "$Dir\\gh." pr merge 7', '.ps1'), ['$Dir\\gh. pr merge 7']);
    assert.deepEqual(wordsOf('& "$Dir\\restic.exe." version', '.ps1'), []);
  });

  it('keeps a written non-gh file name when the script names gh, as it may have copied or linked gh there', () => {
    const copied = ['cp "$(command -v gh)" "$D/restic"', 'ln -s "$(which gh)" "$D/restic"'];
    for (const line of copied) {
      assert.deepEqual(wordsOf(`${line}\n"$D/restic" pr merge 7\n`, '.sh'), ['$D/restic pr merge 7'], line);
    }
    assert.deepEqual(wordsOf('Copy-Item (Get-Command gh).Source "$Dir\\restic.exe"\n& "$Dir\\restic.exe" pr merge 7\n', '.ps1'), ['$Dir\\restic.exe pr merge 7']);
    assert.deepEqual(wordsOf('# see github docs\n"$D/restic" version\n', '.sh'), [], 'github is no gh name');
  });

  it('names each call once, though the file makes it twice', () => {
    assert.deepEqual(wordsOf('gh auth status\ngh auth status\n', '.sh'), ['gh auth status']);
  });

  it('passes a script with no gh and no remote git, and a word gh that is no program', () => {
    assert.deepEqual(wordsOf('Write-Host "gh pr merge is not run here"\nSet-Content -Path C:\\x\\gh.txt -Value 1', '.ps1'), []);
    assert.deepEqual(wordsOf('echo gh push\ngit diff', '.sh'), []);
  });

  it("reads a .md file's fenced blocks by their info string, and a block with no shell word as bash and PowerShell", () => {
    const steps = [
      '# Steps',
      '1. Open the repository settings page and turn on the ruleset.',
      block('powershell', 'PS C:\\work> gh ruleset list'),
      block('console', '$ git push origin main'),
      block('', 'gh secret set KEY'),
      block('cmd', 'gh.exe label list'),
    ].join('\n');
    assert.deepEqual(wordsOf(steps, '.md'), ['gh ruleset list', 'git push origin main', 'gh secret set KEY', 'gh.exe label list']);
  });

  it("reads a .md file's inline code spans outside its blocks, and passes prose and click steps", () => {
    assert.deepEqual(wordsOf('Then run `gh pr view 7` and click Merge.', '.md'), ['gh pr view 7']);
    assert.deepEqual(wordsOf('1. Click Settings, then Rules.\n2. Type `main` in the branch box.\n', '.md'), []);
  });

  it("passes a .md sentence that names a tool in a one-word code span, and still reads a span with a command's words", () => {
    assert.deepEqual(wordsOf('No command here calls `gh` or `git` on your login.', '.md'), []);
    assert.deepEqual(wordsOf('Do not run ` gh ` or `gh.exe` here.', '.md'), []);
    assert.deepEqual(wordsOf('Run `gh auth status`, then `git push origin main`.', '.md'), ['gh auth status', 'git push origin main']);
    assert.deepEqual(wordsOf(block('', 'gh'), '.md'), ['gh'], 'a fenced block is read whole, one word or more');
  });

  it('reads a one-word span a shell expands or splits into a command', () => {
    for (const span of ['{gh,pr,merge,7}', 'gh;gh', 'gh|cat', 'gh&&gh']) {
      assert.notDeepEqual(wordsOf(`Then \`${span}\` once.`, '.md'), [], span);
    }
  });
});

describe('loginCallProblem', () => {
  it('passes a file with no login call', () => {
    assert.equal(loginCallProblem('/t/T1/step.ps1', []), undefined);
  });

  it('names the file, each call, the rule and the route', () => {
    const calls: LoginCall[] = [
      { program: 'gh', words: 'gh pr merge 12' },
      { program: 'git', words: 'git push origin main' },
    ];
    assert.equal(
      loginCallProblem('/t/T1/step.ps1', calls),
      "/t/T1/step.ps1 runs on the human's own login: gh pr merge 12; git push origin main. A hand step never calls the code host's CLI " +
        "or a git command that reaches a remote, which take whatever key the human's keyring holds (core rule 11): hand a repository " +
        'setting as a click path in a .md file, and run a host call or a push yourself after, through teamrig, which uses the key the team saved; ' +
        'a push only the human may make blanks every helper and ssh on its own line (git -c credential.helper= -c protocol.ssh.allow=never push ...), ' +
        'so git asks for a token at its prompt',
    );
  });
});
