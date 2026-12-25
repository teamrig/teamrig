import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { HOLD_ALERT_FLOOR_MS, HOLD_RELOOK_MS, holdThresholdMs, watchHold, type HoldWatchPorts } from './hold-watch.ts';

const MINUTE = 60_000;

describe('holdThresholdMs', () => {
  it('is the factor times the usual time, and never under the floor', () => {
    assert.equal(holdThresholdMs(10 * MINUTE, 3), 30 * MINUTE);
    assert.equal(holdThresholdMs(5_000, 3), HOLD_ALERT_FLOOR_MS);
  });

  it('is unset for a kind with no usual time, and with the factor at 0', () => {
    assert.equal(holdThresholdMs(undefined, 3), undefined);
    assert.equal(holdThresholdMs(10 * MINUTE, 0), undefined);
  });
});

describe('watchHold (T7859)', () => {
  /** Lets the watch's reads settle: setImmediate is not one of the mocked timers. */
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  async function tick(t: TestContext, ms: number): Promise<void> {
    t.mock.timers.tick(ms);
    await settle();
  }

  /** A watched step under the mocked clock: `told` holds the time held of each alert. */
  function step(t: TestContext, over: Partial<HoldWatchPorts> = {}): { readonly ports: HoldWatchPorts; readonly told: number[] } {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    const told: number[] = [];
    const ports: HoldWatchPorts = {
      now: () => Date.now(),
      awayMs: async () => 0,
      holdsHost: async () => true,
      alert: async (heldMs) => {
        told.push(heldMs);
      },
      ...over,
    };
    return { ports, told };
  }

  it('alerts once when the step has held the host for the threshold, and never again', async (t) => {
    const { ports, told } = step(t);
    watchHold(ports, 30 * MINUTE);
    await tick(t, 30 * MINUTE - 1);
    assert.deepEqual(told, []);
    await tick(t, 1);
    assert.deepEqual(told, [30 * MINUTE]);
    await tick(t, 300 * MINUTE);
    assert.deepEqual(told, [30 * MINUTE]);
  });

  it('does not count the time the share is set aside', async (t) => {
    let away = 20 * MINUTE;
    const { ports, told } = step(t, { awayMs: async () => away });
    watchHold(ports, 30 * MINUTE);
    await tick(t, 30 * MINUTE);
    away = 25 * MINUTE;
    await tick(t, 20 * MINUTE);
    assert.deepEqual(told, [], '50 minutes run, 25 of them away');
    await tick(t, 5 * MINUTE);
    assert.deepEqual(told, [30 * MINUTE]);
  });

  it('looks again while the step does not hold the whole host, and alerts once it does', async (t) => {
    let holds = false;
    const { ports, told } = step(t, { holdsHost: async () => holds });
    watchHold(ports, 30 * MINUTE);
    await tick(t, 30 * MINUTE);
    await tick(t, HOLD_RELOOK_MS);
    assert.deepEqual(told, []);
    holds = true;
    await tick(t, HOLD_RELOOK_MS);
    assert.deepEqual(told, [32 * MINUTE]);
  });

  it('reads a holder it cannot read as not held, and away time it cannot read as none', async (t) => {
    let readable = false;
    const { ports, told } = step(t, {
      awayMs: () => Promise.reject(new Error('unreadable')),
      holdsHost: () => (readable ? Promise.resolve(true) : Promise.reject(new Error('unreadable'))),
    });
    watchHold(ports, 30 * MINUTE);
    await tick(t, 30 * MINUTE);
    assert.deepEqual(told, []);
    readable = true;
    await tick(t, HOLD_RELOOK_MS);
    assert.deepEqual(told, [31 * MINUTE]);
  });

  it('never alerts on a step that ended first, before the threshold or while it is looked at', async (t) => {
    let answer: (holds: boolean) => void = () => undefined;
    const { ports, told } = step(t, { holdsHost: () => new Promise<boolean>((resolve) => (answer = resolve)) });
    await watchHold(ports, 30 * MINUTE).stop();
    const looked = watchHold(ports, 30 * MINUTE);
    await tick(t, 30 * MINUTE);
    const stopping = looked.stop();
    answer(true);
    await stopping;
    await tick(t, 300 * MINUTE);
    assert.deepEqual(told, []);
  });

  it('ends only after an alert already being posted', async (t) => {
    let posted: () => void = () => undefined;
    const { ports } = step(t, { alert: () => new Promise<void>((resolve) => (posted = resolve)) });
    const watch = watchHold(ports, 30 * MINUTE);
    await tick(t, 30 * MINUTE);
    let ended = false;
    const stopping = watch.stop().then(() => (ended = true));
    await settle();
    assert.equal(ended, false);
    posted();
    await stopping;
    assert.equal(ended, true);
  });
});
