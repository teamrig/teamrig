import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { APP, CliHarness, TEAM } from '../testing/cli-harness.ts';
import { FakeMergeGit, MAIN_CHECKOUT } from '../testing/fake-merge-git.ts';
import { FakeWorktreeFiles, FakeWorktreeGit } from '../testing/fake-worktrees.ts';
import { EXIT } from './runtime.ts';

const LISTED = { ...TEAM, delivery: { repos: { app: { mainCheckout: MAIN_CHECKOUT } } } };
const WORKTREES = {
  git: new FakeWorktreeGit({ worktrees: [{ path: MAIN_CHECKOUT, branch: 'main', locked: undefined, head: undefined }] }),
  files: new FakeWorktreeFiles(),
};

/** A repository whose commit `at` holds a page behind its code and one that names none. */
function repository(at: string): FakeMergeGit {
  const git = new FakeMergeGit();
  git.heads.set(resolve(MAIN_CHECKOUT), 'base');
  git.files.set(`${at}:docs/queue.md`, '# Queue\n<!-- describes: src/queue/** -->\n');
  git.files.set(`${at}:README.md`, 'hello\n');
  git.pagesChanged = new Map([['docs/queue.md', { commit: 'old', at: new Date('2026-01-01T10:00:00Z') }]]);
  git.paths = ['src/queue/run.ts', 'src/queue/run.test.ts'];
  return git;
}

const STALE = 'STALE 2026-01-01 docs/queue.md:2 "Queue" (src/queue/run.ts)';

describe('runCli: docs stale (T4875)', () => {
  it("reads origin's default branch as last fetched, lists the page behind its code and counts the rest", async () => {
    const git = repository('fetched');
    git.tracking.set('origin/main', 'fetched');
    const result = await new CliHarness(LISTED).run(['docs', 'stale', '--repo', 'app'], { mergeGit: git });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [STALE, 'origin/main: 1 of 1 linked page(s) describe code that changed after them; 1 more page(s) name no code (--unlinked lists them)']);
    assert.deepEqual(git.log, [], 'it fetches and changes nothing');
  });

  it('lists the pages that name no code with --unlinked', async () => {
    const git = repository('base');
    const result = await new CliHarness(LISTED).run(['docs', 'stale', '--repo', 'app', '--unlinked'], { mergeGit: git });
    assert.deepEqual(result.stdout, [STALE, 'UNLINKED README.md', 'HEAD: 1 of 1 linked page(s) describe code that changed after them; 1 more page(s) name no code']);
  });

  it("reads --base in the folder it runs in outside a team, with teamrig's default test patterns", async () => {
    const git = repository('v1');
    const result = await new CliHarness(null, null).run(['docs', 'stale', '--base', 'v1'], { mergeGit: git, worktrees: WORKTREES });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.equal(result.stdout[0], STALE);
  });

  it('refuses a ref that names no commit, and a sweep git could not read', async () => {
    const git = repository('base');
    git.absent.add('gone');
    const unknown = await new CliHarness(LISTED).run(['docs', 'stale', '--repo', 'app', '--base', 'gone'], { mergeGit: git });
    assert.equal(unknown.code, EXIT.refused);
    assert.match(unknown.stdout.join('\n'), /gone names no commit in /);
    git.pagesChanged = undefined;
    const unread = await new CliHarness(LISTED).run(['docs', 'stale', '--repo', 'app'], { mergeGit: git });
    assert.equal(unread.code, EXIT.refused);
    assert.match(unread.stdout.join('\n'), /could not read when the pages at HEAD last changed/);
  });

  it('names a repository the team does not list', async () => {
    const result = await new CliHarness(LISTED).run(['docs', 'stale', '--repo', 'web'], { cwd: APP, mergeGit: repository('base') });
    assert.equal(result.code, EXIT.refused);
  });
});
