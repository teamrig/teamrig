import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { FakeTaskFilesGit } from '../testing/fake-task-files-git.ts';
import { GIT_TASK_FILES, taskFilesOf, teamReposOf } from './task-files.ts';

describe('taskFilesOf (T3190)', () => {
  it("gathers each asked task's changes from every worktree named for it, by the repository's GitHub name", () => {
    const git = new FakeTaskFilesGit()
      .repo('/r/web', 'acme/web')
      .worktree('/r/web', '/w/a', 'feat/t1-parser', ['src/a.ts'])
      .worktree('/r/web', '/w/b', 'fix/t2-guard', ['src/b.ts'])
      .worktree('/r/web', '/w/c', 'docs/t9-other', ['docs/c.md'])
      .repo('/r/api', undefined)
      .worktree('/r/api', '/w/d', 't1-api', ['lib/d.ts']);
    const { files, unread } = taskFilesOf(
      [
        { name: 'web', mainDir: '/r/web' },
        { name: 'api', mainDir: '/r/api' },
      ],
      new Set(['T1', 'T2']),
      git,
    );
    assert.deepEqual(Object.fromEntries(files), {
      T1: [
        { repo: 'acme/web', paths: ['src/a.ts'] },
        { repo: 'api', paths: ['lib/d.ts'] },
      ],
      T2: [{ repo: 'acme/web', paths: ['src/b.ts'] }],
    });
    assert.deepEqual(unread, []);
  });

  it('names each repository or worktree it could not read, and reads the rest', () => {
    const git = new FakeTaskFilesGit().unlisted('/r/web').repo('/r/api', 'acme/api').worktree('/r/api', '/w/a', 'feat/t1-x', undefined).worktree('/r/api', '/w/b', 'feat/t2-y', ['b.ts']);
    const { files, unread } = taskFilesOf(
      [
        { name: 'web', mainDir: '/r/web' },
        { name: 'api', mainDir: '/r/api' },
      ],
      new Set(['T1', 'T2']),
      git,
    );
    assert.deepEqual(Object.fromEntries(files), { T2: [{ repo: 'acme/api', paths: ['b.ts'] }] });
    assert.deepEqual(unread, ['web: its worktrees or default branch could not be read', 'T1: the changes of /w/a could not be read']);
  });
});

describe('teamReposOf (T3190)', () => {
  it("names each delivery repository with its main checkout, a relative one in the team's folder", () => {
    const home = join(tmpdir(), 'team');
    const absolute = join(tmpdir(), 'web');
    assert.deepEqual(teamReposOf({ web: { mainCheckout: absolute }, api: { mainCheckout: 'repos/api' } }, { home }), [
      { name: 'web', mainDir: absolute },
      { name: 'api', mainDir: join(home, 'repos/api') },
    ]);
  });
});

describe('GIT_TASK_FILES', () => {
  it("reads what a branch changes since it left its base, with its uncommitted and untracked paths, and not the base's later changes", () => {
    const repo = new TempRepo('task-files').init();
    try {
      repo.git('symbolic-ref', 'HEAD', 'refs/heads/main');
      const commit = (path: string, message: string): void => {
        repo.write(path, `${message}\n`);
        repo.git('add', '--', path);
        repo.git('commit', '-q', '-m', message);
      };
      commit('a.txt', 'base');
      repo.git('remote', 'add', 'origin', 'https://github.com/Acme/App.git');
      repo.git('switch', '-q', '-c', 'feat/t1-x');
      commit('src/b.txt', 'branch');
      repo.git('switch', '-q', 'main');
      commit('c.txt', 'main moved');
      repo.git('switch', '-q', 'feat/t1-x');
      repo.write('a.txt', 'edited\n');
      repo.write('d.txt', 'new\n');

      assert.deepEqual([...(GIT_TASK_FILES.branchPaths(repo.dir, 'main') ?? [])].sort(), ['a.txt', 'd.txt', 'src/b.txt']);
      assert.equal(GIT_TASK_FILES.branchPaths(repo.dir, 'no-such-base'), undefined);
      assert.equal(GIT_TASK_FILES.hostRepo(repo.dir), 'acme/app');
      assert.equal(GIT_TASK_FILES.defaultBase(repo.dir), undefined);
      repo.git('update-ref', 'refs/remotes/origin/main', 'main');
      repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
      assert.equal(GIT_TASK_FILES.defaultBase(repo.dir), 'origin/main');
      assert.deepEqual(GIT_TASK_FILES.worktrees(repo.dir)?.map((entry) => entry.branch), ['feat/t1-x']);
    } finally {
      repo.remove();
    }
  });
});
