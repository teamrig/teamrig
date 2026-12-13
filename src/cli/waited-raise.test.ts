import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness, OVERSEEN_TEAM, TEAM, type CliResult } from '../testing/cli-harness.ts';
import type { JsonRecord } from '../core/guards.ts';
import { EXIT } from './runtime.ts';

// T6896: a review or approval ask that another session's waiting task names rises to p1 in the same write, and its
// owner hears why: a p2 review that held a merge woke nobody, so the merge sat until the reviewer's next prompt. Any
// other waited-on task rises only to the waiter's priority, so plan order is not inflated.

async function ok(kit: CliHarness, argv: readonly string[]): Promise<CliResult> {
  const result = await kit.run(argv);
  assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
  return result;
}

async function priorityOf(kit: CliHarness, id: string): Promise<string> {
  const shown = (await ok(kit, ['show', id, '--session', 'lead'])).stdout.join('\n');
  const found = /\b(p[0-3])\b/.exec(shown);
  assert.ok(found !== null, shown);
  return found[1] ?? '';
}

async function inboxOf(kit: CliHarness, session: string): Promise<string> {
  return (await kit.run(['inbox', 'read', '--session', session])).stdout.join('\n');
}

/** Alpha's T1, a p3 (in {@link OVERSEEN_TEAM} alpha is the security reviewer, so T1 is a review); bravo's T2 merge at `priority`, started so it may wait. */
async function reviewAndMerge(config: JsonRecord = OVERSEEN_TEAM, priority = 'p2', reviewOwner = 'alpha'): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await ok(kit, ['add', '--title', 'Review branch t2', '--description', 'what and why', '--priority', 'p3', '--owner', reviewOwner, '--session', 'lead']);
  await ok(kit, ['add', '--title', 'Merge t2', '--description', 'what and why', '--priority', priority, '--owner', 'bravo', '--session', 'lead']);
  await ok(kit, ['set', 'T2', '--status', 'in-progress', '--session', 'bravo']);
  await kit.run(['inbox', 'read', '--session', reviewOwner]);
  return kit;
}

const waitOnT1 = ['set', 'T2', '--status', 'waiting', '--waits', 'task:T1', '--note', 'T1 holds the merge', '--session', 'bravo'];

describe('a review or approval ask another session waits on rises to p1 (T6896)', () => {
  it("raises the security reviewer's p3 review a p2 merge waits on to p1, and tells its owner why", async () => {
    const kit = await reviewAndMerge();
    await ok(kit, waitOnT1);
    assert.equal(await priorityOf(kit, 'T1'), 'p1');
    assert.match(await inboxOf(kit, 'alpha'), /bravo: your T1 "Review branch t2": Raised to p1: T2 \(bravo, p2\) waits on its review or approval\.$/m);
  });

  it('raises it to p0 when the waiter is a p0', async () => {
    const kit = await reviewAndMerge(OVERSEEN_TEAM, 'p0');
    await ok(kit, waitOnT1);
    assert.equal(await priorityOf(kit, 'T1'), 'p0');
  });

  it("raises a peer's task only to the waiter's priority, and a p3 waiting on a p3 not at all", async () => {
    const kit = await reviewAndMerge(TEAM);
    await ok(kit, waitOnT1);
    assert.equal(await priorityOf(kit, 'T1'), 'p2');
    assert.match(await inboxOf(kit, 'alpha'), /Raised to p2: T2 \(bravo, p2\) waits on it\.$/m);
    const level = await reviewAndMerge(TEAM, 'p3');
    await ok(level, waitOnT1);
    assert.equal(await priorityOf(level, 'T1'), 'p3');
    assert.doesNotMatch(await inboxOf(level, 'alpha'), /Raised to/);
  });

  it('raises nothing with register.raiseWaitedOn off', async () => {
    const kit = await reviewAndMerge({ ...OVERSEEN_TEAM, register: { raiseWaitedOn: false } });
    await ok(kit, waitOnT1);
    assert.equal(await priorityOf(kit, 'T1'), 'p3');
    assert.doesNotMatch(await inboxOf(kit, 'alpha'), /Raised to/);
  });

  it("leaves the waiter's own task alone: its wait orders its own work", async () => {
    const kit = await reviewAndMerge(OVERSEEN_TEAM, 'p2', 'bravo');
    await ok(kit, waitOnT1);
    assert.equal(await priorityOf(kit, 'T1'), 'p3');
  });

  it("starts a set --ask task of the reviewer at p1 and a peer's at the waiter's priority, with no raise line", async () => {
    const ask = ['set', 'T2', '--status', 'waiting', '--ask', 'alpha', '--text', 'second look at the migration', '--session', 'bravo'];
    const reviewed = await reviewAndMerge();
    await ok(reviewed, ask);
    assert.equal(await priorityOf(reviewed, 'T3'), 'p1');
    assert.doesNotMatch(await inboxOf(reviewed, 'alpha'), /Raised to/);
    const peer = await reviewAndMerge(TEAM);
    await ok(peer, ask);
    assert.equal(await priorityOf(peer, 'T3'), 'p2');
  });
});
