import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { FakeClock } from '../testing/fake-clock.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { FollowWaits, waitForFollows, type FollowWaitHooks, type FollowWaitRequest } from './follow-waits.ts';
import type { FollowReadiness, PendingFollow } from './follows.ts';
import type { WaitTold } from './wait-log.ts';

const LOCK = '/team/delivery/host.lock';
const START = '2026-11-17T08:00:00.000Z';
const MINUTE = 60_000;

function storeOf(clock = new FakeClock(START), options: { readonly pid?: number; readonly alive?: (pid: number) => boolean } = {}) {
  const files = new MemoryFiles({}, clock);
  let next = 0;
  const waits = new FollowWaits(LOCK, {
    files,
    clock,
    pid: options.pid ?? 4100,
    alive: options.alive ?? (() => true),
    newId: () => `w${++next}`,
  });
  return { files, clock, waits };
}

const STEP = { session: 'dev', purpose: 'heavy: T5 merge', arrivedAt: START, follows: ['T3'] };
const REQUEST: FollowWaitRequest = { ...STEP, pollMs: 30_000, alertAfterMs: 120 * MINUTE };
const PENDING: PendingFollow = { id: 'T3', status: 'waiting', owner: 'dev' };
const WAITING: FollowReadiness = { kind: 'wait', reason: 'waiting on T3 (waiting) to land, not yet in line', pending: [PENDING] };

/** Hooks whose look answers each reading in turn, the last one for ever after. */
function hooksOf(answers: readonly FollowReadiness[], extra: Partial<FollowWaitHooks> = {}) {
  const told: WaitTold[] = [];
  const alerts: (readonly PendingFollow[])[] = [];
  let looks = 0;
  const hooks: FollowWaitHooks = {
    look: async () => answers[Math.min(looks++, answers.length - 1)] ?? { kind: 'go' },
    onWait: (one) => told.push(one),
    alert: async (pending) => {
      alerts.push(pending);
    },
    ...extra,
  };
  return { hooks, told, alerts, looks: () => looks };
}

describe('FollowWaits', () => {
  it('lists the live waiting steps, first queued first, leaving out a dead or unreadable one', async () => {
    const { files, waits } = storeOf(new FakeClock(START), { alive: (pid) => pid !== 4100 });
    await waits.join(STEP);
    let ids = 0;
    const live = new FollowWaits(LOCK, { files, clock: new FakeClock(START), pid: 4200, alive: (pid) => pid !== 4100, newId: () => `x${++ids}` });
    await live.join({ ...STEP, purpose: 'heavy: T6 merge', arrivedAt: '2026-11-17T09:00:00.000Z' });
    await live.join({ ...STEP, purpose: 'heavy: T7 ship', arrivedAt: '2026-11-17T07:00:00.000Z' });
    await files.write(`${LOCK}.after/bad.json`, '{"id":');
    const purposes = (await live.list()).map((waiter) => waiter.purpose);
    assert.deepEqual(purposes, ['heavy: T7 ship', 'heavy: T6 merge']);
  });

  it('keeps the team of a step, and reads the record of an older teamrig, which names none', async () => {
    const { waits } = storeOf();
    await waits.join({ ...STEP, team: 'app' });
    await waits.join(STEP);
    assert.deepEqual((await waits.list()).map(({ team }) => team).sort(), ['app', undefined]);
  });

  it("withdraws only the chosen steps of the session, which then no longer hold their record", async () => {
    const { waits } = storeOf();
    const mine = await waits.join(STEP);
    const kept = await waits.join({ ...STEP, purpose: 'heavy: T6 test' });
    const other = await waits.join({ ...STEP, session: 'ops' });
    const done = await waits.withdraw('dev', (waiter) => waiter.purpose.includes('merge'));
    assert.deepEqual(done.map((waiter) => waiter.id), [mine.id]);
    assert.equal(await waits.holds(mine.id), false);
    assert.equal(await waits.holds(kept.id), true);
    assert.equal(await waits.holds(other.id), true);
  });

  it('writes what the step waits on into its record, never bringing back a withdrawn one', async () => {
    const { waits } = storeOf();
    const waiter = await waits.join(STEP);
    assert.equal(await waits.tell(waiter, 'waiting on T3 (waiting)'), true);
    assert.deepEqual((await waits.list())[0]?.waitingOn, { text: 'waiting on T3 (waiting)', since: START });
    await waits.leave(waiter.id);
    assert.equal(await waits.tell(waiter, 'waiting on T3 (in-progress)'), false);
    assert.deepEqual(await waits.list(), []);
  });
});

describe('waitForFollows', () => {
  it('goes at once, recording nothing, when no task holds it', async () => {
    const { clock, waits, files } = storeOf();
    const { hooks, told } = hooksOf([{ kind: 'go' }]);
    assert.deepEqual(await waitForFollows(waits, { clock, sleep: clock.sleep }, REQUEST, hooks), { kind: 'go' });
    assert.deepEqual(told, []);
    assert.deepEqual(await files.list(`${LOCK}.after`), []);
  });

  it('is refused at once, recording nothing, on a refusal', async () => {
    const { clock, waits } = storeOf();
    const { hooks } = hooksOf([{ kind: 'refuse', reason: 'T3 was dropped' }]);
    assert.deepEqual(await waitForFollows(waits, { clock, sleep: clock.sleep }, REQUEST, hooks), { kind: 'refused', reason: 'T3 was dropped' });
  });

  it('waits each poll while a task has not landed, telling each new reason once, then goes and leaves no record', async () => {
    const { clock, waits } = storeOf();
    const later: FollowReadiness = { kind: 'wait', reason: 'waiting on T3 (in-progress) to land, not yet in line', pending: [{ id: 'T3', status: 'in-progress', owner: 'dev' }] };
    const { hooks, told } = hooksOf([WAITING, WAITING, later, { kind: 'go' }]);
    const listed: string[] = [];
    const watched: FollowWaitHooks = {
      ...hooks,
      look: async () => {
        listed.push(...(await waits.list()).map((waiter) => waiter.waitingOn?.text ?? 'none'));
        return hooks.look();
      },
    };
    assert.deepEqual(await waitForFollows(waits, { clock, sleep: clock.sleep }, REQUEST, watched), { kind: 'go' });
    assert.deepEqual(told, [
      { cause: 'after', text: WAITING.reason },
      { cause: 'after', text: later.reason },
    ]);
    assert.deepEqual(clock.sleeps, [30_000, 30_000, 30_000]);
    assert.deepEqual(listed, [WAITING.reason, WAITING.reason, later.reason]);
    assert.deepEqual(await waits.list(), []);
  });

  it('is refused when a followed task is dropped while it waits', async () => {
    const { clock, waits } = storeOf();
    const { hooks } = hooksOf([WAITING, { kind: 'refuse', reason: 'T3 was dropped' }]);
    assert.deepEqual(await waitForFollows(waits, { clock, sleep: clock.sleep }, REQUEST, hooks), { kind: 'refused', reason: 'T3 was dropped' });
    assert.deepEqual(await waits.list(), []);
  });

  it('alerts once past the alert time, and waits on with no time limit', async () => {
    const { clock, waits } = storeOf();
    const answers: FollowReadiness[] = [...Array.from({ length: 400 }, () => WAITING), { kind: 'go' }];
    const { hooks, alerts } = hooksOf(answers);
    assert.deepEqual(await waitForFollows(waits, { clock, sleep: clock.sleep }, REQUEST, hooks), { kind: 'go' });
    assert.deepEqual(alerts, [[PENDING]]);
    assert.equal(clock.sleeps.length, 400);
  });

  it('does not alert before the alert time', async () => {
    const { clock, waits } = storeOf();
    const { hooks, alerts } = hooksOf([...Array.from({ length: 240 }, () => WAITING), { kind: 'go' }]);
    await waitForFollows(waits, { clock, sleep: clock.sleep }, REQUEST, hooks);
    assert.deepEqual(alerts, []);
  });

  it('alerts again once a task it waits on changed owner, not when only its status did', async () => {
    const { clock, waits } = storeOf();
    const working: PendingFollow = { ...PENDING, status: 'in-progress' };
    const handedOn: PendingFollow = { ...working, owner: 'ops' };
    const answers = [PENDING, working, handedOn, handedOn].map((task): FollowReadiness => ({ kind: 'wait', reason: `waiting on T3 (${task.status})`, pending: [task] }));
    const { hooks, alerts } = hooksOf([...answers, { kind: 'go' }]);
    await waitForFollows(waits, { clock, sleep: clock.sleep }, { ...REQUEST, alertAfterMs: 0 }, hooks);
    assert.deepEqual(alerts, [[PENDING], [handedOn]]);
  });

  it('stops at its next look once its record is withdrawn, and does not run', async () => {
    const { clock, waits } = storeOf();
    const { hooks, looks } = hooksOf([WAITING]);
    const withdrawing = {
      clock,
      sleep: async () => {
        await waits.withdraw('dev', () => true);
      },
    };
    assert.deepEqual(await waitForFollows(waits, withdrawing, REQUEST, hooks), { kind: 'withdrawn' });
    assert.equal(looks(), 1);
  });

  it('reads a record withdrawn as its tasks landed as withdrawn, not as a go', async () => {
    const { clock, waits } = storeOf();
    const { hooks } = hooksOf([WAITING, { kind: 'go' }]);
    const racing: FollowWaitHooks = {
      ...hooks,
      look: async () => {
        const answer = await hooks.look();
        if (answer.kind === 'go') {
          await waits.withdraw('dev', () => true);
        }
        return answer;
      },
    };
    assert.deepEqual(await waitForFollows(waits, { clock, sleep: clock.sleep }, REQUEST, racing), { kind: 'withdrawn' });
  });

  it('rejects at its next look once stopped, leaving no record', async () => {
    const { clock, waits } = storeOf();
    const stop = new AbortController();
    const { hooks } = hooksOf([WAITING], { stop: stop.signal });
    stop.abort(new Error('its launching shell ended'));
    await assert.rejects(waitForFollows(waits, { clock, sleep: clock.sleep }, REQUEST, hooks), /its launching shell ended/);
    assert.deepEqual(await waits.list(), []);
  });
});
