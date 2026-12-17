import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitRun, GitRunner } from '../core/git-run.ts';
import { FakeGitPicks } from '../testing/fake-git-picks.ts';
import { gatedGitPicks, GIT_PICKS_TIMEOUT_MS, gitPicksOf, type GitGrepSearch } from './git-picks.ts';

const TOP: GitRun = { status: 0, stdout: 'C:/w\n', stderr: '' };

/** A runner answering `rev-parse` with `top` and `grep` with `grep`, recording each call's words and limit. */
function runner(grep: GitRun, top: GitRun = TOP): GitRunner & { readonly calls: { readonly args: readonly string[]; readonly timeout: number | undefined }[] } {
  const calls: { readonly args: readonly string[]; readonly timeout: number | undefined }[] = [];
  const run: GitRunner = (_dir, args, timeout) => {
    calls.push({ args, timeout });
    return args[0] === 'rev-parse' ? top : grep;
  };
  return Object.assign(run, { calls });
}

const ON_TREE: GitGrepSearch = { trees: ['origin/main'], cached: false, pathspecs: ['src/**', ':!src/testing/**'] };

describe('gitPicksOf', () => {
  it('lists the files of a tree search from the top, asking git grep with no option of the line', () => {
    const run = runner({ status: 0, stdout: 'origin/main:src/a.ts\0origin/main:src/sub/b.ts\0', stderr: '' });
    assert.deepEqual(gitPicksOf(run).files('C:/w/src', ON_TREE), ['C:/w/src/a.ts', 'C:/w/src/sub/b.ts']);
    assert.deepEqual(run.calls, [
      { args: ['rev-parse', '--show-toplevel'], timeout: GIT_PICKS_TIMEOUT_MS },
      { args: ['grep', '-l', '-z', '--full-name', '-e', '', 'origin/main', '--', 'src/**', ':!src/testing/**'], timeout: GIT_PICKS_TIMEOUT_MS },
    ]);
  });

  it('lists the index or the work tree by name alone', () => {
    const run = runner({ status: 0, stdout: 'src/a.ts\0', stderr: '' });
    assert.deepEqual(gitPicksOf(run).files('C:/w', { trees: [], cached: true, pathspecs: ['src/**'] }), ['C:/w/src/a.ts']);
    assert.deepEqual(run.calls[1]?.args, ['grep', '-l', '-z', '--full-name', '--cached', '-e', '', '--', 'src/**']);
  });

  it('reads exit 1 with nothing said as no file, and anything else git does not answer as unsettled', () => {
    assert.deepEqual(gitPicksOf(runner({ status: 1, stdout: '', stderr: '' })).files('C:/w', ON_TREE), []);
    assert.equal(gitPicksOf(runner({ status: 128, stdout: '', stderr: 'fatal: bad revision' })).files('C:/w', ON_TREE), undefined);
    assert.equal(gitPicksOf(runner({ status: 1, stdout: '', stderr: 'error: x' })).files('C:/w', ON_TREE), undefined);
    assert.equal(gitPicksOf(runner({ status: null, stdout: '', stderr: '', unanswered: 'stopped by SIGTERM' })).files('C:/w', ON_TREE), undefined);
    assert.equal(gitPicksOf(runner({ status: 0, stdout: 'HEAD:src/a.ts\0', stderr: '' })).files('C:/w', ON_TREE), undefined, 'a name under no searched tree');
  });

  it('asks no search where git names no work tree top', () => {
    const run = runner({ status: 0, stdout: 'src/a.ts\0', stderr: '' }, { status: 128, stdout: '', stderr: 'fatal: not a git repository' });
    assert.equal(gitPicksOf(run).files('C:/w', ON_TREE), undefined);
    assert.equal(run.calls.length, 1);
  });

  describe('gatedGitPicks', () => {
    it('asks its picks while the gate holds, asking the gate once and only at the first pick', () => {
      let gateAsks = 0;
      const picks = new FakeGitPicks(['C:/w/src/a.ts']);
      const gated = gatedGitPicks(picks, () => {
        gateAsks += 1;
        return true;
      });
      assert.equal(gateAsks, 0, 'no pick yet, no gate ask');
      assert.deepEqual(gated.files('C:/w', ON_TREE), ['C:/w/src/a.ts']);
      assert.deepEqual(gated.files('C:/w', ON_TREE), ['C:/w/src/a.ts']);
      assert.equal(gateAsks, 1);
      assert.equal(picks.asked.length, 2);
    });

    it('settles nothing and asks no pick where the gate does not hold', () => {
      const picks = new FakeGitPicks([]);
      const gated = gatedGitPicks(picks, () => false);
      assert.equal(gated.files('C:/w', ON_TREE), undefined);
      assert.deepEqual(picks.asked, []);
    });
  });

  it("reads a real git's answer for a tree, the index and an exclude", () => {
    const dir = mkdtempSync(join(tmpdir(), 'teamrig-git-picks-'));
    try {
      const git = (...args: string[]): void => {
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t',...args], { cwd: dir, stdio: 'ignore' });
      };
      git('init', '-q', '-b', 'trunk');
      mkdirSync(join(dir, 'scripts'));
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'scripts', 'db-backup.ts'), 'a\n');
      writeFileSync(join(dir, 'scripts', 'run.ts'), 'b\n');
      writeFileSync(join(dir, 'src', 'a.ts'), 'c\n');
      writeFileSync(join(dir, 'src', 'empty.ts'), '');
      git('add', '.');
      git('commit', '-q', '-m', 'files');
      const picks = gitPicksOf();
      const tails = (files: string[] | undefined): string[] | undefined => files?.map((file) => file.slice(file.lastIndexOf('/', file.lastIndexOf('/') - 1) + 1)).sort();
      assert.deepEqual(tails(picks.files(join(dir, 'src'), { trees: ['HEAD'], cached: false, pathspecs: [':/scripts/*backup*'] })), ['scripts/db-backup.ts']);
      assert.deepEqual(tails(picks.files(dir, { trees: [], cached: true, pathspecs: ['**', ':!scripts/**'] })), ['src/a.ts'], 'an empty file has no line to print');
      assert.deepEqual(picks.files(dir, { trees: ['HEAD'], cached: false, pathspecs: ['docs/**'] }), []);
      assert.equal(picks.files(dir, { trees: ['no-such-tree'], cached: false, pathspecs: ['src/**'] }), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
