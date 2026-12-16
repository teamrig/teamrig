import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { FakeTaskFilesGit } from '../testing/fake-task-files-git.ts';
import { CommittedPathsCache } from './committed-cache.ts';
import { GIT_TASK_FILES, taskFilesOf, teamReposOf, type TaskFilesAsk } from './task-files.ts';

/** `ids` by their committed paths only. */
function committedOnly(...ids: string[]): TaskFilesAsk {
  return { ids: new Set(ids), withUncommitted: new Set() };
}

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
      committedOnly('T1', 'T2'),
      git,
      CommittedPathsCache.parse(undefined),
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
      committedOnly('T1', 'T2'),
      git,
      CommittedPathsCache.parse(undefined),
    );
    assert.deepEqual(Object.fromEntries(files), { T2: [{ repo: 'acme/api', paths: ['b.ts'] }] });
    assert.deepEqual(unread, ['web: its worktrees or default branch could not be read', 'T1: the changes of /w/a could not be read']);
  });

  it('reads the committed paths of a head once, and again only once that head moves', () => {
    const repos = [{ name: 'web', mainDir: '/r/web' }];
    const cache = CommittedPathsCache.parse(undefined);
    const first = new FakeTaskFilesGit().repo('/r/web', 'acme/web').worktree('/r/web', '/w/a', 'feat/t1-x', ['a.ts'], { head: 'c1' }).worktree('/r/web', '/w/b', 'feat/t2-y', ['b.ts'], { head: 'c2' });
    taskFilesOf(repos, committedOnly('T1', 'T2'), first, cache);
    assert.deepEqual(first.committedReads, ['/w/a', '/w/b']);

    const again = new FakeTaskFilesGit().repo('/r/web', 'acme/web').worktree('/r/web', '/w/a', 'feat/t1-x', ['stale.ts'], { head: 'c1' }).worktree('/r/web', '/w/b', 'feat/t2-y', ['b2.ts'], { head: 'c3' });
    const { files } = taskFilesOf(repos, committedOnly('T1', 'T2'), again, CommittedPathsCache.parse(cache.format()));
    assert.deepEqual(again.committedReads, ['/w/b'], 'only the moved head is read');
    assert.deepEqual(Object.fromEntries(files), { T1: [{ repo: 'acme/web', paths: ['a.ts'] }], T2: [{ repo: 'acme/web', paths: ['b2.ts'] }] });
  });

  it('reads uncommitted paths only for the tasks asked for them, and never caches a worktree with no head', () => {
    const repos = [{ name: 'web', mainDir: '/r/web' }];
    const git = new FakeTaskFilesGit()
      .repo('/r/web', 'acme/web')
      .worktree('/r/web', '/w/a', 'feat/t1-x', ['a.ts'], { uncommitted: ['new.ts'] })
      .worktree('/r/web', '/w/b', 'feat/t2-y', ['b.ts'], { head: undefined, uncommitted: ['other.ts'] });
    const cache = CommittedPathsCache.parse(undefined);
    const { files } = taskFilesOf(repos, { ids: new Set(['T1', 'T2']), withUncommitted: new Set(['T1']) }, git, cache);
    assert.deepEqual(git.uncommittedReads, ['/w/a']);
    assert.deepEqual(Object.fromEntries(files), { T1: [{ repo: 'acme/web', paths: ['a.ts', 'new.ts'] }], T2: [{ repo: 'acme/web', paths: ['b.ts'] }] });
    assert.deepEqual(cache.get('origin/main', 'head:/w/a'), ['a.ts']);

    taskFilesOf(repos, committedOnly('T2'), git, cache);
    assert.deepEqual(git.committedReads, ['/w/a', '/w/b', '/w/b'], 'a worktree with no head is read each time');
  });

  it("keeps only the heads a task worktree still has checked out, and all of them when a repository could not be listed", () => {
    const cache = CommittedPathsCache.parse(undefined);
    cache.set('origin/main', 'gone', ['old.ts']);
    const git = new FakeTaskFilesGit().repo('/r/web', 'acme/web').worktree('/r/web', '/w/a', 'feat/t1-x', ['a.ts'], { head: 'c1' }).unlisted('/r/api');
    taskFilesOf([{ name: 'web', mainDir: '/r/web' }, { name: 'api', mainDir: '/r/api' }], committedOnly('T1'), git, cache);
    assert.deepEqual(cache.get('origin/main', 'gone'), ['old.ts'], 'an unlisted repository may still hold it');

    taskFilesOf([{ name: 'web', mainDir: '/r/web' }], committedOnly('T1'), git, cache);
    assert.equal(cache.get('origin/main', 'gone'), undefined);
    assert.deepEqual(cache.get('origin/main', 'c1'), ['a.ts']);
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
