import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeWorktreeFiles, FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import type { WorktreeEntry } from './git.ts';
import { pruneWorktrees, sortWorktrees, worktreePruneSummary, type PruneTask, type WorktreePruneRequest } from './worktree-prune.ts';

const MAIN = '/w/main';
const LANDED = '/w/fix-t1-landed';
const DETACHED = '/w/fix-t2-merged';

const TASKS: Readonly<Record<string, PruneTask>> = {
  T1: { owner: 'alpha', finished: true },
  T2: { owner: 'alpha', finished: true },
  T3: { owner: 'alpha', finished: false },
  T4: { owner: 'bravo', finished: true },
};

const REQUEST: WorktreePruneRequest = {
  mainDir: MAIN,
  cwd: MAIN,
  base: undefined,
  caller: 'alpha',
  taskOf: (id) => (Object.hasOwn(TASKS, id) ? TASKS[id] : undefined),
};

const entry = (path: string, branch: string | undefined, locked?: string): WorktreeEntry => ({ path, branch, locked, head: undefined });

/** A repository whose T1 worktree is on a landed branch and whose T2 worktree a merge left on a detached HEAD, both clean. */
function world(answers: FakeGitAnswers = {}): { files: FakeWorktreeFiles; git: FakeWorktreeGit; lines: string[]; run: (apply: boolean, request?: Partial<WorktreePruneRequest>) => ReturnType<typeof pruneWorktrees> } {
  const files = new FakeWorktreeFiles({ [`${LANDED}/a.ts`]: { kind: 'file' }, [`${DETACHED}/a.ts`]: { kind: 'file' } });
  const git = new FakeWorktreeGit(
    {
      worktrees: [entry(MAIN, 'main'), entry(LANDED, 'fix/t1-landed'), entry(DETACHED, undefined)],
      changes: [],
      tracked: ['a.ts'],
      defaultBase: 'origin/main',
      commitsNotOn: 0,
      headCommitsNotOn: 0,
      at: { [LANDED]: {}, [DETACHED]: {} },
      ...answers,
    },
    (top) => files.delete(top),
  );
  const lines: string[] = [];
  return { files, git, lines, run: (apply, request = {}) => pruneWorktrees({ ...REQUEST, ...request }, { git, files }, apply, (line) => lines.push(line)) };
}

describe('sortWorktrees', () => {
  it("takes only the caller's worktrees of finished tasks, and counts the rest", () => {
    const sorted = sortWorktrees(
      [entry(LANDED, 'fix/t1-landed'), entry('/w/proof-t2-old-code', undefined), entry('/w/c', 't3-goes-on'), entry('/w/d', 't4-of-bravo'), entry('/w/e', 'spike'), entry('/w/f', 't99-unknown'), entry('/w/review', undefined)],
      REQUEST,
    );
    assert.deepEqual(sorted, {
      candidates: [
        { path: LANDED, task: 'T1', branch: 'fix/t1-landed' },
        { path: '/w/proof-t2-old-code', task: 'T2', branch: undefined },
      ],
      unfinished: 1,
      others: 1,
      unnamed: 3,
    });
  });

  it('reads no task from the folder of a worktree whose branch names none', () => {
    assert.equal(sortWorktrees([entry(LANDED, 'spike')], REQUEST).unnamed, 1);
  });
});

describe('pruneWorktrees', () => {
  it('lists in a dry run what would go and changes nothing', async () => {
    const { git, lines, run } = world();
    const end = await run(false);
    assert.equal(end.kind, 'pruned');
    assert.deepEqual(lines, [
      `would remove ${LANDED} (T1) and its branch fix/t1-landed: every commit of it is on origin/main`,
      `would remove ${DETACHED} (T2): on no branch, every commit of its HEAD is on origin/main`,
    ]);
    assert.deepEqual(git.steps, []);
  });

  it('removes each worktree, and its branch when it is on one', async () => {
    const { git, run } = world();
    const end = await run(true);
    assert.ok(end.kind === 'pruned');
    assert.deepEqual([end.result.removed, end.result.kept, end.result.failed], [2, 0, 0]);
    assert.deepEqual(git.steps, [`worktree remove ${LANDED} in ${MAIN}`, `branch -D fix/t1-landed in ${MAIN}`, `worktree remove ${DETACHED} in ${MAIN}`]);
  });

  it('keeps one with changes, telling why, and removes the rest', async () => {
    const { git, lines, run } = world({ at: { [LANDED]: { changes: ['a.ts'] }, [DETACHED]: {} } });
    const end = await run(true);
    assert.ok(end.kind === 'pruned');
    assert.deepEqual([end.result.removed, end.result.kept], [1, 1]);
    assert.equal(lines[0], `kept ${LANDED} (T1): ${LANDED} has uncommitted changes or untracked files (a.ts): commit or remove them first`);
    assert.deepEqual(git.steps, [`worktree remove ${DETACHED} in ${MAIN}`]);
  });

  it('keeps a branch on the base by subject alone, and a detached HEAD the default branch does not hold', async () => {
    const { git, lines, run } = world({ subjectsNotOn: 0, at: { [LANDED]: { commitsNotOn: 1 }, [DETACHED]: { headCommitsNotOn: 1 } } });
    const end = await run(true);
    assert.ok(end.kind === 'pruned');
    assert.equal(end.result.kept, 2);
    assert.match(lines[0] ?? '', /fix\/t1-landed has 1 commit\(s\) whose change is not on origin\/main/);
    assert.match(lines[1] ?? '', /it is on no branch, and git does not show every commit of its HEAD on the default branch/);
    assert.deepEqual(git.steps, []);
  });

  it('keeps a locked worktree and the one it runs in', async () => {
    const { git, lines, run } = world({ worktrees: [entry(MAIN, 'main'), entry(LANDED, 'fix/t1-landed', 'in use'), entry(DETACHED, undefined)] });
    await run(true, { cwd: DETACHED });
    assert.match(lines[0] ?? '', /is locked \(in use\)/);
    assert.match(lines[1] ?? '', /this runs inside/);
    assert.deepEqual(git.steps, []);
  });

  it('judges a branch against --base, a detached HEAD always against the default branch', async () => {
    const { git, run } = world();
    await run(false, { base: 'origin/next' });
    assert.deepEqual([git.bases, git.headBases], [['origin/next'], ['origin/main']]);
  });

  it('tells a removal that fails and goes on with the rest', async () => {
    const { git, lines, run } = world({ removal: { ok: false, reason: 'fatal: busy' } });
    const end = await run(true);
    assert.ok(end.kind === 'pruned');
    assert.deepEqual([end.result.removed, end.result.failed], [0, 2]);
    assert.equal(lines[0], `failed ${LANDED} (T1): git worktree remove ${LANDED}: fatal: busy`);
    assert.equal(git.steps.length, 2);
  });

  it('refuses when git cannot list the worktrees', async () => {
    assert.deepEqual(await world({ worktrees: undefined }).run(true), { kind: 'refused', reason: `git cannot list the worktrees of ${MAIN}` });
  });

  it('sums up what went, what stayed and what was left alone', async () => {
    const end = await world().run(false);
    assert.ok(end.kind === 'pruned');
    assert.equal(worktreePruneSummary(end.result, false), 'worktrees: 2 to remove, 0 of finished tasks kept; left alone: 0 of your unfinished tasks, 0 of other sessions, 0 naming no task');
    assert.match(worktreePruneSummary(end.result, true), /^worktrees: 2 removed,/);
  });
});
