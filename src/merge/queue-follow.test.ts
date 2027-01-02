import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HostPullStand, PullStand } from '../issues/host.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { followQueue, QUEUE_FOLLOW_POLL_MS, type QueueEnd } from './queue-follow.ts';

const HEAD = 'a'.repeat(40);
const OLD = { id: 'RFMQE_old', reason: 'failed_checks' };
const NEW = { id: 'RFMQE_new', reason: 'merge_conflict' };
const BEFORE: PullStand = { id: 'PR_1', state: 'open', draft: false, head: HEAD, base: 'main', defaultBranch: 'main', mergeQueue: true, queued: false, conflicts: false, checks: 'passing', checksHead: HEAD, lastRemoval: OLD };

const stand = (change: Partial<PullStand>): HostPullStand => ({ kind: 'read', pull: { ...BEFORE, ...change } });
const QUEUED = stand({ queued: true });

/** Follows for `polls` polls a host answering `reads` in turn, its last answer from then on. */
async function follow(reads: readonly HostPullStand[], polls = 4): Promise<{ readonly end: QueueEnd; readonly clock: FakeClock; readonly asked: number }> {
  const clock = new FakeClock();
  let asked = 0;
  const read = async (): Promise<HostPullStand> => {
    const answer = reads[Math.min(asked, reads.length - 1)];
    asked += 1;
    assert.ok(answer !== undefined);
    return answer;
  };
  const end = await followQueue({ queued: BEFORE, read, clock, sleep: clock.sleep, waitMs: polls * QUEUE_FOLLOW_POLL_MS });
  return { end, clock, asked };
}

describe('followQueue (T5372)', () => {
  const ends: readonly { readonly name: string; readonly reads: readonly HostPullStand[]; readonly end: QueueEnd }[] = [
    { name: 'merged once it landed', reads: [QUEUED, stand({ state: 'merged' })], end: { kind: 'merged' } },
    { name: 'merged, though the host names the landing as a removal', reads: [stand({ state: 'merged', lastRemoval: { id: 'RFMQE_new', reason: 'merged' } })], end: { kind: 'merged' } },
    { name: 'dropped with the reason of a new removal', reads: [QUEUED, stand({ lastRemoval: NEW })], end: { kind: 'dropped', reason: 'merge_conflict' } },
    { name: 'dropped with no reason when the host gives none', reads: [stand({ lastRemoval: { id: 'RFMQE_new', reason: null } })], end: { kind: 'dropped', reason: null } },
    { name: 'moved when its head changed, whatever dropped it', reads: [stand({ head: 'b'.repeat(40), lastRemoval: NEW })], end: { kind: 'moved', head: 'b'.repeat(40) } },
    { name: 'closed when it was closed unmerged', reads: [stand({ state: 'closed', lastRemoval: NEW })], end: { kind: 'closed' } },
  ];
  for (const { name, reads, end } of ends) {
    it(`ends ${name}`, async () => {
      assert.deepEqual((await follow(reads)).end, end);
    });
  }

  it('takes a removal from before the queue for an old one, never this drop', async () => {
    assert.deepEqual((await follow([stand({ lastRemoval: OLD })])).end, { kind: 'waiting', unread: undefined });
  });

  it('goes on while a removed pull request is queued again, or the host names its landing before it shows merged', async () => {
    const { end, asked } = await follow([stand({ queued: true, lastRemoval: NEW }), stand({ lastRemoval: { id: 'RFMQE_new', reason: 'merged' } }), stand({ state: 'merged' })]);
    assert.deepEqual(end, { kind: 'merged' });
    assert.equal(asked, 3);
  });

  it('stops at its time limit, its last sleep cut to what is left', async () => {
    const { end, clock, asked } = await follow([QUEUED], 2.5);
    assert.deepEqual(end, { kind: 'waiting', unread: undefined });
    assert.deepEqual(clock.sleeps, [QUEUE_FOLLOW_POLL_MS, QUEUE_FOLLOW_POLL_MS, QUEUE_FOLLOW_POLL_MS / 2]);
    assert.equal(asked, 3);
  });

  it('reads nothing with no time to wait', async () => {
    assert.deepEqual(await follow([QUEUED], 0).then(({ end, asked }) => ({ end, asked })), { end: { kind: 'waiting', unread: undefined }, asked: 0 });
  });

  it('tries a failed read again, and names it only when the last one failed', async () => {
    const failed: HostPullStand = { kind: 'failed', reason: 'gh timed out' };
    assert.deepEqual((await follow([failed, stand({ lastRemoval: NEW })])).end, { kind: 'dropped', reason: 'merge_conflict' });
    assert.deepEqual((await follow([QUEUED, failed])).end, { kind: 'waiting', unread: 'gh timed out' });
    assert.deepEqual((await follow([failed, QUEUED])).end, { kind: 'waiting', unread: undefined });
    assert.deepEqual((await follow([{ kind: 'missing' }])).end, { kind: 'waiting', unread: 'the code host shows no such pull request' });
  });
});
