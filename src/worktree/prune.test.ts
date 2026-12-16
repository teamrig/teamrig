import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { FakeWorktreeFiles, FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import { bundleName } from './branch-delete.ts';
import type { LoggedCommit } from './git.ts';
import type { PullState } from '../issues/pull.ts';
import { applyPrune, describePrune, planPrune, planRemotePrune, pruneSummary, type PrunePlan, type PruneRequest, type PullLookup, type RemotePruneRequest } from './prune.ts';

const MAIN = '/repo/main';
const ARCHIVE = join('/team', 'archive', 'branches');

const commit = (id: string, parents: readonly string[], subject: string): LoggedCommit => ({ id, parents, subject });

/** The base, newest first: m4 landed x by a rebase merge that changed its patch, m2 is where most branches part. */
const BASE_LOG = [commit('m4', ['m3'], 'feat(x): land x'), commit('m3', ['m2'], 'fix(y): y'), commit('m2', ['m1'], 'chore: z'), commit('m1', [], 'first')];

/** The commits the local branches hold and the base does not. */
const OFF_BASE = [
  commit('x1', ['m2'], 'feat(x): land x'),
  commit('u1', ['m3'], 'feat(u): never landed'),
  commit('o1', ['m3'], 'chore: z'),
  commit('c1', ['m3'], 'feat(c): in a worktree'),
  commit('r1', [], 'a root of its own'),
  commit('w1', ['m1'], 'fix(y): y'),
  commit('w2', ['w1', 'm3'], 'Merge main into w'),
  commit('s1', ['m2'], 'fix(y): y'),
  commit('e1', ['m3'], 'feat(x): land x'),
];

/** The patch of each commit that changes anything: x1 and w1 match their twins on the base, s1 does not, e1 is empty. */
const PATCHES = { x1: 'px', m4: 'px', w1: 'py', m3: 'py', s1: 'p-other', m2: 'pz' };

/** A repository where each branch shows one way prune decides. */
const WORLD: FakeGitAnswers = {
  defaultBase: 'origin/main',
  localBranches: [
    { name: 'main', tip: 'm4' },
    { name: 'merged', tip: 'm2' },
    { name: 'by-subject', tip: 'x1' },
    { name: 'unlanded', tip: 'u1' },
    { name: 'subject-before-fork', tip: 'o1' },
    { name: 'checked', tip: 'c1' },
    { name: 'orphan', tip: 'r1' },
    { name: 'merged-main-in', tip: 'w2' },
    { name: 'subject-only', tip: 's1' },
    { name: 'empty-commit', tip: 'e1' },
  ],
  worktrees: [
    { path: MAIN, branch: 'main', locked: undefined, head: undefined },
    { path: '/repo/checked', branch: 'checked', locked: undefined, head: undefined },
    { path: '/repo/spike', branch: undefined, locked: undefined, head: undefined },
  ],
  offBase: OFF_BASE,
  baseLog: BASE_LOG,
  patches: PATCHES,
};

const REQUEST: PruneRequest = { mainDir: MAIN, base: undefined, branchArchive: ARCHIVE };

function readyPlan(answers: FakeGitAnswers, request: PruneRequest): PrunePlan {
  const decision = planPrune(new FakeWorktreeGit(answers), request);
  if (decision.kind !== 'ready') {
    assert.fail(decision.reason);
  }
  return decision.plan;
}

describe('planPrune', () => {
  it('deletes a branch with no commit off the base, bundles one landed by subject and patch, keeps the rest with why (T4636)', () => {
    const plan = readyPlan(WORLD, REQUEST);
    assert.equal(plan.base, 'origin/main', 'the base origin/HEAD names');
    assert.deepEqual(plan.deletions, [
      { name: 'by-subject', base: 'origin/main', bundle: join(ARCHIVE, bundleName('by-subject', 'x1')) },
      { name: 'empty-commit', base: 'origin/main', bundle: join(ARCHIVE, bundleName('empty-commit', 'e1')) },
      { name: 'merged', base: 'origin/main' },
      { name: 'merged-main-in', base: 'origin/main', bundle: join(ARCHIVE, bundleName('merged-main-in', 'w2')) },
    ]);
    assert.deepEqual(plan.kept, [
      { name: 'checked', why: 'checked-out' },
      { name: 'main', why: 'base' },
      { name: 'orphan', why: 'no-shared-history' },
      { name: 'subject-before-fork', why: 'unlanded' },
      { name: 'subject-only', why: 'subject-only' },
      { name: 'unlanded', why: 'unlanded' },
    ]);
  });

  it('keeps a branch on the base by subject alone, whose patch no base commit of that subject carries (the lead, 12-01)', () => {
    const plan = readyPlan(WORLD, REQUEST);
    assert.ok(!plan.deletions.some((branch) => branch.name === 'subject-only'));
    assert.deepEqual(
      plan.kept.find((branch) => branch.name === 'subject-only'),
      { name: 'subject-only', why: 'subject-only' },
    );
  });

  it('reads the patches once, of the commits matched by subject and their twins on the base alone', () => {
    const git = new FakeWorktreeGit(WORLD);
    assert.equal(planPrune(git, REQUEST).kind, 'ready');
    assert.deepEqual(git.patchReads, [['x1', 'm4', 'e1', 'w1', 'm3', 's1']]);
  });

  it('reads no patch when no branch matches by subject', () => {
    const git = new FakeWorktreeGit({ ...WORLD, localBranches: [{ name: 'merged', tip: 'm2' }], patches: undefined });
    assert.equal(planPrune(git, REQUEST).kind, 'ready');
    assert.deepEqual(git.patchReads, []);
  });

  it('keeps a branch landed by subject alone when there is no archive to save it in', () => {
    const plan = readyPlan(WORLD, { mainDir: MAIN, base: undefined });
    assert.deepEqual(
      plan.deletions.map((branch) => branch.name),
      ['merged'],
    );
    assert.deepEqual(
      plan.kept.filter((branch) => branch.why === 'no-archive').map((branch) => branch.name),
      ['by-subject', 'empty-commit', 'merged-main-in'],
    );
  });

  it('takes the base given over the one origin/HEAD names, and keeps its local branch', () => {
    const plan = readyPlan({ ...WORLD, defaultBase: undefined }, { ...REQUEST, base: 'main' });
    assert.equal(plan.base, 'main');
    assert.ok(plan.kept.some((branch) => branch.name === 'main' && branch.why === 'base'));
  });

  it('refuses with no base to compare with, a base git would read as an option, or a read git cannot answer', () => {
    const git = (answers: FakeGitAnswers, request: PruneRequest = REQUEST): string => {
      const decision = planPrune(new FakeWorktreeGit(answers), request);
      return decision.kind === 'refused' ? decision.reason : 'ready';
    };
    assert.match(git({ ...WORLD, defaultBase: undefined }), /--base <ref>/);
    assert.match(git(WORLD, { ...REQUEST, base: '--all' }), /reads as an option/);
    for (const missing of ['localBranches', 'worktrees', 'offBase', 'baseLog'] as const) {
      assert.match(git({ ...WORLD, [missing]: undefined }), /git cannot list/, missing);
    }
    assert.match(git({ ...WORLD, patches: undefined }), /git cannot read the patches/);
  });
});

describe('pruneSummary and describePrune', () => {
  it('count what goes, what is saved first and what stays by why, and tell each delete of a dry run', () => {
    const plan = readyPlan(WORLD, REQUEST);
    assert.equal(
      pruneSummary(plan, false),
      'origin/main: 4 branch(es) to delete, 3 of them saved first; kept 6: 1 the base itself, 1 checked out in a worktree, 2 with a commit whose subject is not on the base, 1 on the base by subject but not by patch, 1 sharing no history with the base',
    );
    assert.match(pruneSummary(plan, true), /^origin\/main: 4 branch\(es\) deleted,/);
    assert.deepEqual(describePrune(plan), [
      `would save by-subject to ${join(ARCHIVE, bundleName('by-subject', 'x1'))}, then delete it`,
      `would save empty-commit to ${join(ARCHIVE, bundleName('empty-commit', 'e1'))}, then delete it`,
      'would delete merged',
      `would save merged-main-in to ${join(ARCHIVE, bundleName('merged-main-in', 'w2'))}, then delete it`,
    ]);
  });

  it('end on the kept count alone when nothing is kept', () => {
    const plan: PrunePlan = { mainDir: MAIN, base: 'main', deletions: [], kept: [] };
    assert.equal(pruneSummary(plan, false), 'main: 0 branch(es) to delete, 0 of them saved first; kept 0');
  });
});

describe('applyPrune', () => {
  const plan: PrunePlan = {
    mainDir: MAIN,
    base: 'origin/main',
    deletions: [
      { name: 'by-subject', base: 'origin/main', bundle: join(ARCHIVE, 'by-subject-x1.bundle') },
      { name: 'merged', base: 'origin/main' },
    ],
    kept: [],
  };

  it('saves each branch landed by subject before deleting it, and deletes the others as they are', async () => {
    const git = new FakeWorktreeGit();
    const files = new FakeWorktreeFiles();
    const told: string[] = [];
    assert.equal(await applyPrune(plan, { git, files }, (line) => told.push(line)), 0);
    assert.deepEqual(git.steps, [`bundle create ${join(ARCHIVE, 'by-subject-x1.bundle')} by-subject ^origin/main in ${MAIN}`, `branch -D by-subject in ${MAIN}`, `branch -D merged in ${MAIN}`]);
    assert.deepEqual(files.madeFolders, [resolve(ARCHIVE)], 'the archive folder made before the save');
    assert.deepEqual(told, [`saved by-subject to ${join(ARCHIVE, 'by-subject-x1.bundle')}, then deleted it`, 'deleted merged']);
  });

  it('keeps a branch whose save failed, tells each failure and goes on with the rest', async () => {
    const git = new FakeWorktreeGit({ bundling: { ok: false, reason: 'disk full' }, deletion: { ok: false, reason: 'not found' } });
    const told: string[] = [];
    assert.equal(await applyPrune(plan, { git, files: new FakeWorktreeFiles() }, (line) => told.push(line)), 2);
    assert.ok(!git.steps.includes(`branch -D by-subject in ${MAIN}`), 'a branch whose save failed is kept');
    assert.deepEqual(told, [`FAILED cannot save by-subject to ${join(ARCHIVE, 'by-subject-x1.bundle')}: disk full; the branch is kept`, 'FAILED git branch -D merged: not found']);
  });
});

describe('planRemotePrune (T6932)', () => {
  const remote: FakeGitAnswers = {
    ...WORLD,
    remoteBranches: [
      { name: 'main', tip: 'm4' },
      { name: 'merged', tip: 'm2' },
      { name: 'unlanded', tip: 'u1' },
    ],
    remoteOffBase: OFF_BASE,
  };
  const request = (pulls: PullLookup): RemotePruneRequest => ({ mainDir: MAIN, remote: 'origin', base: undefined, branchArchive: ARCHIVE, protectedBranches: ['main'], pulls });
  const reading = (states: Readonly<Record<string, readonly PullState[]>>): PullLookup => ({ kind: 'host', read: () => Promise.resolve({ kind: 'read', states: new Map(Object.entries(states)) }) });

  it('fetches first, and asks the code host only of branches not kept before their commits count', async () => {
    const git = new FakeWorktreeGit(remote);
    const asked: (readonly string[])[] = [];
    const decision = await planRemotePrune(git, request({
        kind: 'host',
        read: (branches) => {
          asked.push(branches);
          return Promise.resolve({ kind: 'read', states: new Map<string, readonly PullState[]>([['merged', []], ['unlanded', ['merged']]]) });
        },
      }));
    assert.equal(decision.kind, 'ready');
    assert.deepEqual(git.steps, [`fetch --prune origin in ${MAIN}`]);
    assert.deepEqual(asked, [['merged', 'unlanded']]);
    assert.deepEqual(decision.kind === 'ready' ? decision.plan.deletions.map((branch) => `${branch.name} ${branch.why}`) : [], ['merged landed', 'unlanded merged']);
  });

  it('keeps a branch the answer leaves out, as no read showed it heads no open pull request', async () => {
    const decision = await planRemotePrune(new FakeWorktreeGit(remote), request(reading({ unlanded: [] })));
    assert.deepEqual(decision.kind === 'ready' ? decision.plan.kept : [], [
      { name: 'main', why: 'base' },
      { name: 'merged', why: 'pulls-unread' },
      { name: 'unlanded', why: 'unlanded' },
    ]);
  });

  it('refuses, changing nothing on the remote, when git cannot list its branches', async () => {
    const decision = await planRemotePrune(new FakeWorktreeGit({ ...remote, remoteBranches: undefined }), request(reading({})));
    assert.equal(decision.kind, 'refused');
  });
});
