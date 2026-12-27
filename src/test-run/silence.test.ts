import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { DEFAULT_QUEUE } from '../config/defaults.ts';
import { CpuGate } from '../delivery/cpu.ts';
import { CLOSE_GRACE_MS, watchSilence, type SilenceEnd, type WatchedChild } from './silence.ts';

/** A run the test drives: it prints and closes only when told, and counts the calls that let it go. */
class FakeRun extends EventEmitter implements WatchedChild {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 4321;
  unrefs = 0;

  kill(): boolean {
    return true;
  }

  unref(): void {
    this.unrefs += 1;
  }

  /** Whether the watch has let go of its pipes and its handle. */
  letGo(): boolean {
    return this.stdout.destroyed && this.stderr.destroyed && this.unrefs === 1;
  }
}

const IDLE_MS = 1_000;

/** Lets settled promises run; immediates are not faked by the timers mock. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Watches the run on a calm host with a kill that is done at once, keeping how the watch ended. */
function watched(run: FakeRun, kill: () => Promise<void> = () => Promise.resolve()): SilenceEnd[] {
  const ends: SilenceEnd[] = [];
  const calm = new CpuGate(new FakeHostCpu(80), new FakeClock().sleep, DEFAULT_QUEUE);
  void watchSilence(run, IDLE_MS, kill, () => {}, calm).then((end) => ends.push(end));
  return ends;
}

describe('watchSilence, once it has killed a silent run (T8191)', () => {
  it('ends without the run when it never closes, letting go of its pipes and its handle', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const run = new FakeRun();
    const ends = watched(run);
    t.mock.timers.tick(IDLE_MS);
    await flush();
    t.mock.timers.tick(CLOSE_GRACE_MS - 1);
    await flush();
    assert.deepEqual([ends, run.letGo()], [[], false], 'the run has its whole grace to close');
    t.mock.timers.tick(1);
    await flush();
    assert.deepEqual(ends, [{ kind: 'idle', silentMs: IDLE_MS }]);
    assert.equal(run.letGo(), true);
  });

  it('starts the grace only once the kill is done', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const run = new FakeRun();
    let release = (): void => {};
    const ends = watched(run, () => new Promise((resolve) => (release = resolve)));
    t.mock.timers.tick(IDLE_MS);
    await flush();
    t.mock.timers.tick(CLOSE_GRACE_MS);
    await flush();
    assert.deepEqual(ends, [], 'a kill still at work is waited for');
    release();
    await flush();
    t.mock.timers.tick(CLOSE_GRACE_MS);
    await flush();
    assert.deepEqual(ends, [{ kind: 'idle', silentMs: IDLE_MS }]);
  });

  it('leaves a run that closes in time as it is', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const run = new FakeRun();
    const ends = watched(run);
    t.mock.timers.tick(IDLE_MS);
    await flush();
    run.emit('close', null, 'SIGKILL');
    await flush();
    assert.deepEqual(ends, [{ kind: 'idle', silentMs: IDLE_MS }]);
    t.mock.timers.tick(CLOSE_GRACE_MS);
    await flush();
    assert.equal(run.letGo(), false);
  });
});
