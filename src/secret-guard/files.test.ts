import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { DEFAULT_SECRET_GUARD } from '../config/defaults.ts';
import { programsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { FakeGitPicks } from '../testing/fake-git-picks.ts';
import { testSecrets } from '../testing/host.ts';
import { fileFindings, isPrinter, pathspecPattern } from './files.ts';
import { describeFinding } from './findings.ts';
import { NO_GIT_PICKS, type GitPicks } from './git-picks.ts';
import { DEFAULT_SECRET_PATHS, SecretPaths } from './paths.ts';
import { secretRulesOf } from './rules.ts';

const rules = secretRulesOf(DEFAULT_SECRET_GUARD, 'C:/u', 'win32', testSecrets());
// Made at run time, so no key-shaped text sits in the source.
const PUBLIC = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString();

/** What the line's programs print by file, each program's output taken as printed; `picks` answers a `git grep`'s ask. */
function printed(command: string, dialect: ShellDialect = 'bash', picks: GitPicks = NO_GIT_PICKS): string[] {
  return programsOf(command, { cwd: 'C:/w', home: 'C:/u', dialect })
    .flatMap((run) => fileFindings(run, rules, picks))
    .map(describeFinding);
}

describe('fileFindings', () => {
  it('names the secret files a printer prints, by argument, option value or stdin', () => {
    assert.deepEqual(printed('cat .env; head -5 ~/.ssh/id_rsa; sort < /w/app/.env.local; dd if=server.key; tr -d x < .env'), [
      'the content of .env',
      'the content of ~/.ssh/id_rsa',
      'the content of /w/app/.env.local',
      'the content of server.key',
      'the content of .env',
    ]);
  });

  it('lets a kept file, a public key and a program that prints no content pass', () => {
    assert.deepEqual(printed('cat .env.example ~/.ssh/id_rsa.pub; ls -la .env; cp .env .env.bak; wc -c .env; cat README.md'), []);
  });

  it('reads a wildcard as the secret names it may match, with no leading dot in bash', () => {
    assert.deepEqual(printed('cat .env*; cat certs/*.pem'), ['the content of .env*', 'the content of certs/*.pem']);
    assert.deepEqual(printed('grep TOKEN *'), []);
    assert.deepEqual(printed('Get-Content *', 'powershell'), ['the content of *']);
  });

  it('reads the script or pattern a printer takes first as no file, unless an option gives it', () => {
    assert.deepEqual(printed("grep -E \"^diff --git\" w.patch | sed 's/^diff --git a\\///; s/ b\\/.*//' | tr '\\n' ' '"), []);
    assert.deepEqual(printed("grep -n .env README.md; rg '\\.env' src; awk '/.env/' a.txt; jq '.env' package.json; sed -n '/.env/p' a.txt"), []);
    assert.deepEqual(printed("Select-String '.*' README.md", 'powershell'), []);
    assert.deepEqual(
      printed("sed -n 1,5p .env; grep -e x .env; grep x .env -e y; grep -A 3 x .env; awk -v a=1 '{print}' .env; jq -r . .env; grep -- -x .env"),
      Array.from({ length: 7 }, () => 'the content of .env'),
    );
  });

  it("reads a process's environ file as the environment", () => {
    assert.deepEqual(printed('cat /proc/self/environ; tr "\\0" "\\n" < /proc/1/environ'), ['the whole environment', 'the whole environment']);
  });

  it('names the files a git call prints, and only with a patch for a log', () => {
    assert.deepEqual(printed('git show HEAD:.env; git log -p -- .env; git -C /w diff .env'), [
      'the content of .env',
      'the content of .env',
      'the content of .env',
    ]);
    assert.deepEqual(printed('git log -- .env; git status; git add .env; git -c core.pager=cat log --stat'), []);
  });

  it('judges a .pub.pem a git call prints by name, as it prints another revision than the working copy (#875)', () => {
    // The working copy of every .pub.pem holds a public key: a direct read passes, a git call does not.
    const keyed = { ...rules, paths: new SecretPaths(DEFAULT_SECRET_PATHS, 'C:/u', true, () => PUBLIC) };
    const keyedPrinted = (command: string): string[] =>
      programsOf(command, { cwd: 'C:/w', home: 'C:/u', dialect: 'bash' })
        .flatMap((run) => fileFindings(run, keyed, NO_GIT_PICKS))
        .map(describeFinding);
    assert.deepEqual(keyedPrinted('cat k.pub.pem'), []);
    assert.deepEqual(keyedPrinted('git show HEAD~1:k.pub.pem; git diff HEAD~1 -- k.pub.pem; git log -p -- k.pub.pem'), [
      'the content of k.pub.pem',
      'the content of k.pub.pem',
      'the content of k.pub.pem',
    ]);
  });

  it('reads a search pattern as a pattern, not a file, in git grep and grep alike (T2175)', () => {
    const pattern = '"(secret|password|api_key)\\s*=\\s*process\\.env"';
    for (const dialect of ['bash', 'powershell'] as const) {
      assert.deepEqual(printed(`git grep -nE ${pattern} -- src; git grep -n -e ${pattern} src; grep -rnE -e ${pattern} src`, dialect), [], dialect);
    }
    assert.deepEqual(printed(`git grep -nE ${pattern} -- .env; git grep -n x HEAD:.env; grep -e ${pattern} .env`), [
      'the content of .env',
      'the content of .env',
      'the content of .env',
    ]);
  });

  it('reads the words after -- as pathspecs: one that excludes names nothing, magic comes off the rest (T6689)', () => {
    for (const dialect of ['bash', 'powershell'] as const) {
      assert.deepEqual(
        printed(
          "git grep -n x -- src ':!*.test.ts' ':!src/testing/recorded/**'; git diff a b -- . ':!docs/**'; git diff -- ':(exclude).env' ':^.env' ':(top,exclude).env' ':/!.env'",
          dialect,
        ),
        [],
        dialect,
      );
    }
    assert.deepEqual(printed("git diff -- ':(top).env'; git show HEAD -- ':/.env'; git log -p -- ':!src' .env; git grep x -- '::.env'"), [
      'the content of .env',
      'the content of .env',
      'the content of .env',
      'the content of .env',
    ]);
    // A revision's file is named before --; after it, git reads every word as a path.
    assert.deepEqual(printed('git diff -- HEAD:.env; git show HEAD:.env --'), ['the content of .env']);
    assert.deepEqual(printed("git --literal-pathspecs diff -- ':!.env'; git --literal-pathspecs diff -- .env"), ['the content of .env']);
  });

  it('reads the wildcards of a path git takes as git does, a leading dot included, in bash too (T6785)', () => {
    assert.deepEqual(printed("git diff -- 'src/*'; git log -p -- src/*; git show HEAD -- '*'"), [
      'the content of src/*',
      'the content of src/*',
      'the content of *',
    ]);
    assert.deepEqual(printed('cat src/*'), [], "the shell expands a printer's word, skipping a leading dot");
  });

  describe('a git grep pathspec its text refuses, judged by the tracked files git says it picks (T6785)', () => {
    const LINE = "git grep -n x origin/main -- 'src/**' ':!src/testing/**'";

    it('passes when git lists the files and none is a secret, asking with the trees and every pathspec', () => {
      assert.deepEqual(printed(LINE), ['the content of src/**'], 'with no ask the text rule refuses it');
      const picks = new FakeGitPicks(['C:/w/src/a.ts', 'C:/w/src/db-backup.ts']);
      assert.deepEqual(printed(LINE, 'bash', picks), []);
      // A drive path's folder resolves by Windows rules on every host.
      assert.deepEqual(picks.asked, [{ dir: 'C:\\w', search: { trees: ['origin/main'], cached: false, pathspecs: ['src/**', ':!src/testing/**'] } }]);
    });

    it('refuses when git lists a secret file, or settles nothing', () => {
      assert.deepEqual(printed(LINE, 'bash', new FakeGitPicks(['C:/w/src/a.ts', 'C:/w/src/.env'])), ['the content of src/**']);
      assert.deepEqual(printed(LINE, 'bash', new FakeGitPicks(undefined)), ['the content of src/**']);
    });

    it('reads the revisions apart from the pattern and the option values, and --cached in any abbreviation', () => {
      const picks = new FakeGitPicks([]);
      printed("git grep -A 3 -e x HEAD main -- 'src/**'; git grep --cached x -- 'src/**'; git grep --cach -e x -- 'src/**'", 'bash', picks);
      assert.deepEqual(
        picks.asked.map(({ search }) => [search.trees, search.cached]),
        [
          [['HEAD', 'main'], false],
          [[], true],
          [[], true],
        ],
      );
    });

    it('asks git in the folder a -C leads the search to, past the options that keep the pager off (#3784)', () => {
      const picks = new FakeGitPicks(['C:/v/src/a.ts']);
      assert.deepEqual(printed("git -C C:/v grep -n x origin/main -- 'src/**'; git --no-pager -C /c/v -C sub grep x -- 'src/**'", 'bash', picks), []);
      assert.deepEqual(
        picks.asked.map(({ dir }) => dir),
        ['C:\\v', 'C:\\v\\sub'],
      );
      assert.deepEqual(printed("git -C C:/v grep x -- 'src/**'", 'bash', new FakeGitPicks(['C:/v/src/.env'])), ['the content of src/**']);
    });

    it('asks nothing for a line whose text passes, or one an ask could read differently', () => {
      const picks = new FakeGitPicks([]);
      assert.deepEqual(printed('git grep x -- src; git grep x origin/main -- src', 'bash', picks), []);
      const unsettled = [
        "git -c core.pager=less grep x -- 'src/**'",
        "git -CC:/v grep x -- 'src/**'",
        "git -C a/.. grep -e x -- 'src/**'",
        "git -C a -C .. grep x -- 'src/**'",
        "git --git-dir=C:/v/.git grep x -- 'src/**'",
        "git grep --untracked x -- 'src/**'",
        "git grep --no-index x -- 'src/**'",
        "git grep --recurse x -- 'src/**'",
        "git grep x HEAD:src -- 'src/**'",
      ];
      for (const line of unsettled) {
        assert.deepEqual(printed(line, 'bash', picks), ['the content of src/**'], line);
      }
      assert.deepEqual(picks.asked, []);
    });
  });

  it('takes the magic off a pathspec, naming nothing for one that excludes', () => {
    assert.deepEqual(
      [':!x/**', ':^x', ':(exclude)x', ':(top, exclude)x', ':/!:x', ':(top)x', ':/x', '::x', ':x', ':', ':()', 'x', '!x'].map(pathspecPattern),
      [[], [], [], [], [], ['x'], ['x'], ['x'], ['x'], ['.'], ['.'], ['x'], ['!x']],
    );
  });

  it('reads PowerShell and cmd printers', () => {
    assert.deepEqual(printed('Get-Content ~/.npmrc; gc -Path .env -Raw', 'powershell'), ['the content of ~/.npmrc', 'the content of .env']);
    assert.deepEqual(printed('cmd /c type .env'), ['the content of .env']);
  });

  it('knows the printers by name', () => {
    assert.equal(isPrinter('get-content'), true);
    assert.equal(isPrinter('tee'), false);
  });
});
