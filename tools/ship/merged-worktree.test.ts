import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { type MergedWorktreeDeps, clearMergedWorktree } from './merged-worktree.ts';
import { TempRepo } from '../lib/temp-repo.ts';

const DIR = resolve('worktrees', 'fix-t1-x');
const MERGED = { head: 'fix/t1-x', sha: 'a'.repeat(40) } as const;
const BY_HAND = `once it is done with: teamrig worktree remove "${DIR}" --delete-branch`;

/** A linked worktree at the merged head; a test overrides what one git read answers. */
const LINKED: Readonly<Record<string, string>> = {
  'rev-parse --git-dir': join(DIR, '..', 'main', '.git', 'worktrees', 'fix-t1-x'),
  'rev-parse --git-common-dir': join(DIR, '..', 'main', '.git'),
  'rev-parse --show-toplevel': DIR,
  'rev-parse --abbrev-ref HEAD': MERGED.head,
  'rev-parse HEAD': MERGED.sha,
};

interface Fake {
  readonly deps: MergedWorktreeDeps;
  /** The fetch and each CLI run, in the order they came. */
  readonly steps: string[];
  readonly lines: string[];
}

function fake(git: Readonly<Record<string, string>> = {}, over: Partial<Pick<MergedWorktreeDeps, 'fetchMain' | 'runCli'>> = {}): Fake {
  const answers = { ...LINKED, ...git };
  const steps: string[] = [];
  const lines: string[] = [];
  const deps: MergedWorktreeDeps = {
    git: (...args) => answers[args.join(' ')] ?? assert.fail(`unexpected git ${args.join(' ')}`),
    fetchMain: () => {
      steps.push('fetch');
    },
    runCli: args => {
      steps.push(args.join(' '));
      return Promise.resolve(0);
    },
    out: line => {
      lines.push(line);
    },
    ...over,
  };
  return { deps, steps, lines };
}

test('the merged worktree goes with its branch, main fetched first', async () => {
  const { deps, steps, lines } = fake();
  await clearMergedWorktree(DIR, MERGED, deps);
  assert.deepEqual(steps, ['fetch', `worktree remove ${DIR} --delete-branch`]);
  assert.deepEqual(lines, []);
});

test('a dir below the worktree top removes the worktree it is in', async () => {
  const { deps, steps } = fake();
  await clearMergedWorktree(join(DIR, 'tools'), MERGED, deps);
  assert.deepEqual(steps, ['fetch', `worktree remove ${DIR} --delete-branch`]);
});

test('the main checkout is left alone, unsaid', async () => {
  const { deps, steps, lines } = fake({ 'rev-parse --git-dir': '.git', 'rev-parse --git-common-dir': '.git' });
  await clearMergedWorktree(DIR, MERGED, deps);
  assert.deepEqual(steps, []);
  assert.deepEqual(lines, []);
});

for (const [name, git, why] of [
  ['another branch checked out', { 'rev-parse --abbrev-ref HEAD': 'fix/t2-y' }, 'it has fix/t2-y checked out, not the merged fix/t1-x'],
  ['a detached HEAD', { 'rev-parse --abbrev-ref HEAD': 'HEAD' }, 'it has HEAD checked out, not the merged fix/t1-x'],
  ['a commit made after the merge', { 'rev-parse HEAD': 'b'.repeat(40) }, 'fix/t1-x is at bbbbbbb, not the merged aaaaaaa'],
] as const) {
  test(`a worktree with ${name} is kept, with the reason and the command`, async () => {
    const { deps, steps, lines } = fake(git);
    await clearMergedWorktree(DIR, MERGED, deps);
    assert.deepEqual(steps, []);
    assert.deepEqual(lines, [`KEPT the worktree ${DIR}: ${why}; ${BY_HAND}`]);
  });
}

test('a removal the CLI refuses is one KEPT line, never a throw', async () => {
  const { deps, lines } = fake({}, { runCli: () => Promise.resolve(2) });
  await clearMergedWorktree(DIR, MERGED, deps);
  assert.deepEqual(lines, [`KEPT the worktree ${DIR}: teamrig worktree remove exited 2; ${BY_HAND}`]);
});

test('a git that fails keeps the worktree', async () => {
  const { deps, steps, lines } = fake();
  const failing: MergedWorktreeDeps = {
    ...deps,
    git: () => {
      throw new Error('fatal: not a git repository');
    },
  };
  await clearMergedWorktree(DIR, MERGED, failing);
  assert.deepEqual(steps, []);
  assert.deepEqual(lines, [`KEPT the worktree ${DIR}: fatal: not a git repository; ${BY_HAND}`]);
});

test('a fetch that fails keeps the worktree, since the removal would judge it on an old main', async () => {
  const { deps, steps, lines } = fake(
    {},
    {
      fetchMain: () => {
        throw new Error('could not resolve host');
      },
    },
  );
  await clearMergedWorktree(DIR, MERGED, deps);
  assert.deepEqual(steps, []);
  assert.deepEqual(lines, [`KEPT the worktree ${DIR}: could not resolve host; ${BY_HAND}`]);
});

test('on real git, a linked worktree is told from the main checkout', async t => {
  const repo = new TempRepo('merged-worktree');
  t.after(() => repo.remove());
  repo.init();
  repo.write('a.txt', 'one\n');
  repo.git('add', '.');
  repo.git('commit', '-q', '-m', 'chore: one');
  const linked = join(repo.outside, 'fix-t1-x');
  repo.git('worktree', 'add', '-q', '-b', MERGED.head, linked);
  const gitIn = (dir: string): MergedWorktreeDeps['git'] => (...args) => repo.git('-C', dir, ...args).trim();
  const { deps, steps, lines } = fake();

  // The main checkout has its own branch, so only the git folders keep it out: a KEPT line here would be wrong.
  await clearMergedWorktree(repo.dir, { head: 'main', sha: 'c'.repeat(40) }, { ...deps, git: gitIn(repo.dir) });
  assert.deepEqual(steps, []);
  assert.deepEqual(lines, []);

  await clearMergedWorktree(linked, { head: MERGED.head, sha: gitIn(linked)('rev-parse', 'HEAD') }, { ...deps, git: gitIn(linked) });
  assert.deepEqual(steps, ['fetch', `worktree remove ${resolve(linked)} --delete-branch`]);
  assert.deepEqual(lines, []);
});
