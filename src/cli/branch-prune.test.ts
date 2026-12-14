import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeGh, ghPull } from '../testing/fake-gh.ts';
import { FakeWorktreeFiles, FakeWorktreeGit, type FakeGitAnswers } from '../testing/fake-worktrees.ts';
import { bundleName } from '../worktree/branch-delete.ts';
import type { WorktreePorts } from '../worktree/remove.ts';
import { EXIT } from './runtime.ts';

const MAIN = resolve('/w/main');
const ARCHIVE = join(TEAM_HOME, 'state', 'archive', 'branches');
const BUNDLE = join(ARCHIVE, bundleName('t2-landed', 'x1'));

/** main, a merged branch, one landed by a rebase merge that changed its patch, and one with work not on main. */
function repository(answers: FakeGitAnswers = {}): { git: FakeWorktreeGit; ports: WorktreePorts } {
  const git = new FakeWorktreeGit({
    defaultBase: 'origin/main',
    worktrees: [{ path: '/w/main', branch: 'main', locked: undefined, head: undefined }],
    localBranches: [
      { name: 'main', tip: 'm3' },
      { name: 't1-merged', tip: 'm2' },
      { name: 't2-landed', tip: 'x1' },
      { name: 't3-open', tip: 'u1' },
    ],
    offBase: [
      { id: 'x1', parents: ['m2'], subject: 'feat(x): add x' },
      { id: 'u1', parents: ['m3'], subject: 'feat(u): not yet' },
    ],
    baseLog: [
      { id: 'm3', parents: ['m2'], subject: 'feat(x): add x' },
      { id: 'm2', parents: ['m1'], subject: 'second' },
      { id: 'm1', parents: [], subject: 'first' },
    ],
    patches: { x1: 'px', m3: 'px' },
    ...answers,
  });
  return { git, ports: { git, files: new FakeWorktreeFiles() } };
}

describe('runCli: branch prune (T4636)', () => {
  it('lists what it would delete and the counts, changing nothing, without --yes', async () => {
    const { git, ports } = repository();
    const result = await new CliHarness().run(['branch', 'prune'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      'would delete t1-merged',
      `would save t2-landed to ${BUNDLE}, then delete it`,
      'origin/main: 2 branch(es) to delete, 1 of them saved first; kept 2: 1 the base itself, 1 with a commit whose subject is not on the base',
      'dry run: nothing changed; give --yes to delete them',
    ]);
    assert.deepEqual(git.steps, []);
  });

  it("with --yes saves a branch landed by subject to the team's state archive, then deletes it and the merged one", async () => {
    const { git, ports } = repository();
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(git.steps, [`branch -D t1-merged in ${MAIN}`, `bundle create ${BUNDLE} t2-landed ^origin/main in ${MAIN}`, `branch -D t2-landed in ${MAIN}`]);
    assert.equal(result.stdout.at(-1), 'OK origin/main: 2 branch(es) deleted, 1 of them saved first; kept 2: 1 the base itself, 1 with a commit whose subject is not on the base');
  });

  it('keeps a branch landed by subject alone outside a team, with no archive to save it in', async () => {
    const { git, ports } = repository();
    const result = await new CliHarness(null, null).run(['branch', 'prune', '--yes', '--base', 'main'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(git.steps, [`branch -D t1-merged in ${MAIN}`]);
    assert.match(result.stdout.at(-1) ?? '', /^OK main: 1 branch\(es\) deleted, 0 of them saved first; kept 3: .*1 on the base by patch, with no team archive/);
  });

  it('keeps a branch on the base by subject but not by patch, saving and deleting nothing of it', async () => {
    const { git, ports } = repository({ patches: { x1: 'px', m3: 'p-other' } });
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(git.steps, [`branch -D t1-merged in ${MAIN}`]);
    assert.match(result.stdout.at(-1) ?? '', /^OK origin\/main: 1 branch\(es\) deleted, 0 of them saved first; kept 3: .*1 on the base by subject but not by patch/);
  });

  it('acts on the repository --repo names in delivery.repos, from any folder', async () => {
    const { git, ports } = repository();
    const config = { ...TEAM, delivery: { repos: { web: { mainCheckout: '/w/web' } } } };
    const result = await new CliHarness(config).run(['branch', 'prune', '--repo', 'web', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(git.steps.every((step) => step.endsWith(`in ${resolve('/w/web')}`)), git.steps.join('\n'));
  });

  it('refuses, changing nothing, where git cannot list the history against the base', async () => {
    const { git, ports } = repository({ baseLog: undefined });
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /^REFUSED git cannot list the branches, worktrees and history of .* against origin\/main/);
    assert.deepEqual(git.steps, []);
  });

  it('fails, naming each failed delete, once it carried out the rest', async () => {
    const { ports } = repository({ deletion: { ok: false, reason: 'error: cannot lock ref' } });
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports });
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout, [
      'FAILED git branch -D t1-merged: error: cannot lock ref',
      'FAILED git branch -D t2-landed: error: cannot lock ref',
      'FAILED 2 of 2 branch(es) not deleted; the rest carried out',
    ]);
  });
});

const ORIGIN = 'https://github.com/acme/web.git';
const HOSTED = { ...TEAM, github: { repos: ['acme/web'] } };

/**
 * The repository above with origin's branches: its default and a protected branch, one whose pull request merged
 * (squashed, so its commit is not on main), one heading an open pull request, one landed with none, one checked out in
 * a worktree, one whose pull request closed unmerged, and one with work not on main whose only pull request is a fork's.
 */
function hosted(answers: FakeGitAnswers = {}): { git: FakeWorktreeGit; ports: WorktreePorts; gh: FakeGh } {
  const { git, ports } = repository({
    origin: ORIGIN,
    worktrees: [
      { path: '/w/main', branch: 'main', locked: undefined, head: undefined },
      { path: '/w/t7', branch: 't7-worktree', locked: undefined, head: undefined },
    ],
    remoteBranches: [
      { name: 'main', tip: 'm3' },
      { name: 'master', tip: 'm2' },
      { name: 't4-merged-pull', tip: 'q4' },
      { name: 't5-open-pull', tip: 'm2' },
      { name: 't6-landed', tip: 'm2' },
      { name: 't7-worktree', tip: 'm2' },
      { name: 't8-closed-pull', tip: 'q8' },
      { name: 't9-fork-pull', tip: 'q9' },
    ],
    remoteOffBase: [
      { id: 'q4', parents: ['m3'], subject: 'feat(q): squashed away' },
      { id: 'q8', parents: ['m3'], subject: 'feat(q): never merged' },
      { id: 'q9', parents: ['m3'], subject: 'feat(q): still going' },
    ],
    ...answers,
  });
  const gh = new FakeGh().holdsPulls('acme/web', [
    ghPull('acme/web', 4, { head: 't4-merged-pull', state: 'MERGED' }),
    ghPull('acme/web', 5, { head: 't5-open-pull', state: 'OPEN' }),
    ghPull('acme/web', 8, { head: 't8-closed-pull', state: 'CLOSED' }),
    ghPull('acme/web', 9, { head: 't9-fork-pull', state: 'MERGED', fork: true }),
  ]);
  return { git, ports, gh };
}

const MERGED_BUNDLE = join(ARCHIVE, bundleName('origin-t4-merged-pull', 'q4'));
const CLOSED_BUNDLE = join(ARCHIVE, bundleName('origin-t8-closed-pull', 'q8'));

describe('runCli: branch prune on origin (T6932)', () => {
  it('lists the branches on origin whose work is on main or whose pull request merged or closed, deleting nothing', async () => {
    const { git, ports, gh } = hosted();
    const result = await new CliHarness(HOSTED).run(['branch', 'prune'], { worktrees: ports, gh });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout.slice(3), [
      `would save origin/t4-merged-pull to ${MERGED_BUNDLE}, then delete it: its pull request merged`,
      'would delete origin/t6-landed: its work is on the base',
      `would save origin/t8-closed-pull to ${CLOSED_BUNDLE}, then delete it: its pull request closed`,
      'origin against origin/main: 3 branch(es) to delete, 2 of them saved first; kept 5: 1 the base itself, 1 protected [pushGuard.protectedBranches], ' +
        '1 checked out in a worktree, 1 with an open pull request, 1 with a commit whose subject is not on the base',
      'dry run: nothing changed; give --yes to delete them',
    ]);
    assert.deepEqual(git.steps, [`fetch --prune origin in ${MAIN}`]);
  });

  it('with --yes saves and deletes those branches on origin, each leased to the tip it was judged at, never the open, protected or worktree ones', async () => {
    const { git, ports, gh } = hosted();
    const result = await new CliHarness(HOSTED).run(['branch', 'prune', '--yes'], { worktrees: ports, gh });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    // A bundle of a remote branch names it as origin/<branch>; a local one names origin/main only as its base.
    const remote = git.steps.filter((step) => / origin\/(?!main )/u.test(step) || step.startsWith('push'));
    assert.deepEqual(remote, [
      `bundle create ${MERGED_BUNDLE} origin/t4-merged-pull ^origin/main in ${MAIN}`,
      `push origin --delete t4-merged-pull (lease q4) in ${MAIN}`,
      `push origin --delete t6-landed (lease m2) in ${MAIN}`,
      `bundle create ${CLOSED_BUNDLE} origin/t8-closed-pull ^origin/main in ${MAIN}`,
      `push origin --delete t8-closed-pull (lease q8) in ${MAIN}`,
    ]);
    assert.match(result.stdout.at(-1) ?? '', /^OK origin against origin\/main: 3 branch\(es\) deleted, 2 of them saved first; kept 5/);
  });

  it('keeps every branch on origin while no code host lists the repository, as none can be shown to have no open pull request', async () => {
    const { git, ports, gh } = hosted();
    const result = await new CliHarness().run(['branch', 'prune', '--yes'], { worktrees: ports, gh });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(!git.steps.some((step) => step.startsWith('push')), git.steps.join('\n'));
    assert.match(result.stdout.at(-1) ?? '', /^OK origin against origin\/main: 0 branch\(es\) deleted, 0 of them saved first; kept 8: .*5 whose pull requests could not be read/);
    const dry = await new CliHarness().run(['branch', 'prune'], { worktrees: hosted().ports, gh });
    assert.ok(dry.stdout.includes(`origin: no pull request was read (origin ${ORIGIN} is no repository the team config lists for a code host), so every branch there is kept`), dry.stdout.join('\n'));
  });

  it('keeps every branch on origin when its pull requests cannot be read', async () => {
    const { git, ports } = hosted();
    const gh = new FakeGh().failsPulls('acme/web', { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 502\n' });
    const result = await new CliHarness(HOSTED).run(['branch', 'prune', '--yes'], { worktrees: ports, gh });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(!git.steps.some((step) => step.startsWith('push')), git.steps.join('\n'));
  });

  it('keeps every branch on origin, saying why, outside a team, for an origin naming no owner/name, and with the connector off here', async () => {
    const cases: readonly { harness: CliHarness; origin: string; env: Record<string, string>; why: string }[] = [
      { harness: new CliHarness(null, null), origin: ORIGIN, env: {}, why: 'outside a team no code host is read' },
      { harness: new CliHarness(HOSTED), origin: 'web', env: {}, why: 'origin web is no repository the team config lists for a code host' },
      { harness: new CliHarness(HOSTED), origin: ORIGIN, env: { TEAMRIG_CONNECTOR_GITHUB: ' Off ' }, why: 'TEAMRIG_CONNECTOR_GITHUB=off turns the github connector off on this machine' },
    ];
    for (const { harness, origin, env, why } of cases) {
      const { ports, gh } = hosted({ origin });
      const result = await harness.run(['branch', 'prune', '--base', 'origin/main'], { worktrees: ports, gh, env });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      assert.ok(result.stdout.includes(`origin: no pull request was read (${why}), so every branch there is kept`), result.stdout.join('\n'));
      assert.equal(gh.ran.length, 0, why);
    }
  });

  it('prunes the local branches alone, saying why, when origin cannot be fetched', async () => {
    const { git, ports, gh } = hosted({ fetching: { ok: false, reason: 'could not resolve host' } });
    const result = await new CliHarness(HOSTED).run(['branch', 'prune', '--yes'], { worktrees: ports, gh });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.ok(git.steps.includes(`branch -D t1-merged in ${MAIN}`));
    assert.ok(!git.steps.some((step) => step.startsWith('push')), git.steps.join('\n'));
    assert.equal(result.stdout.at(-1), 'origin: its branches are left as they are: cannot fetch origin to read its branches: could not resolve host');
  });

  it('fails, naming each failed delete on origin, once it carried out the rest', async () => {
    const { ports, gh } = hosted({ remoteDeletion: { 't6-landed': { ok: false, reason: 'stale info' } } });
    const result = await new CliHarness(HOSTED).run(['branch', 'prune', '--yes'], { worktrees: ports, gh });
    assert.equal(result.code, EXIT.failed);
    assert.ok(result.stdout.includes('FAILED git push --delete origin/t6-landed: stale info'), result.stdout.join('\n'));
    assert.equal(result.stdout.at(-1), 'FAILED 1 of 5 branch(es) not deleted; the rest carried out');
  });
});
