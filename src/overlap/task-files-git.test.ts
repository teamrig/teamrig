import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { GIT_TASK_FILES } from './task-files-git.ts';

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

      assert.deepEqual(GIT_TASK_FILES.committedPaths(repo.dir, 'main'), ['src/b.txt']);
      assert.equal(GIT_TASK_FILES.committedPaths(repo.dir, 'no-such-base'), undefined);
      assert.deepEqual([...(GIT_TASK_FILES.uncommittedPaths(repo.dir) ?? [])].sort(), ['a.txt', 'd.txt']);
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
