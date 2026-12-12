import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness, TEAM, type CliResult } from '../testing/cli-harness.ts';
import type { JsonRecord } from '../core/guards.ts';
import { EXIT } from './runtime.ts';

// T6896: a task another session's waiting task names rises to p1 in the same write, and its owner hears why: a p2
// review that held a merge woke nobody, so the merge sat until the reviewer's next prompt.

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

/** Alpha's T1 review, a p2; bravo's T2 merge at `priority`, started so it may wait. */
async function reviewAndMerge(config: JsonRecord = TEAM, priority = 'p1', reviewOwner = 'alpha'): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await ok(kit, ['add', '--title', 'Review branch t2', '--description', 'what and why', '--priority', 'p2', '--owner', reviewOwner, '--session', 'lead']);
  await ok(kit, ['add', '--title', 'Merge t2', '--description', 'what and why', '--priority', priority, '--owner', 'bravo', '--session', 'lead']);
  await ok(kit, ['set', 'T2', '--status', 'in-progress', '--session', 'bravo']);
  await kit.run(['inbox', 'read', '--session', reviewOwner]);
  return kit;
}

const waitOnReview = ['set', 'T2', '--status', 'waiting', '--waits', 'task:T1', '--note', 'the review holds the merge', '--session', 'bravo'];

describe('a task another session waits on rises to p1 (T6896)', () => {
  it('raises a p2 review a p1 merge waits on to p1, and tells its owner why', async () => {
    const kit = await reviewAndMerge();
    await ok(kit, waitOnReview);
    assert.equal(await priorityOf(kit, 'T1'), 'p1');
    assert.match(await inboxOf(kit, 'alpha'), /bravo: your T1 "Review branch t2": Raised to p1: T2 \(bravo, p1\) waits on it\.$/m);
  });

  it('raises it to p0 when the waiter is a p0', async () => {
    const kit = await reviewAndMerge(TEAM, 'p0');
    await ok(kit, waitOnReview);
    assert.equal(await priorityOf(kit, 'T1'), 'p0');
  });

  it('raises nothing with register.raiseWaitedOn off', async () => {
    const kit = await reviewAndMerge({ ...TEAM, register: { raiseWaitedOn: false } });
    await ok(kit, waitOnReview);
    assert.equal(await priorityOf(kit, 'T1'), 'p2');
    assert.doesNotMatch(await inboxOf(kit, 'alpha'), /Raised to/);
  });

  it("leaves the waiter's own task alone: its wait orders its own work", async () => {
    const kit = await reviewAndMerge(TEAM, 'p1', 'bravo');
    await ok(kit, waitOnReview);
    assert.equal(await priorityOf(kit, 'T1'), 'p2');
  });

  it('leaves a set --ask task at the priority it takes from its waiter, with no raise line', async () => {
    const kit = await reviewAndMerge();
    await ok(kit, ['set', 'T2', '--status', 'waiting', '--ask', 'alpha', '--text', 'second look at the migration', '--session', 'bravo']);
    assert.equal(await priorityOf(kit, 'T3'), 'p1');
    assert.doesNotMatch(await inboxOf(kit, 'alpha'), /Raised to/);
  });
});
