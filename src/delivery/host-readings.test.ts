import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { RunningTimers } from '../testing/fake-timers.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { CPU_READ_GAP_MS } from './cpu.ts';
import { CpuCeiling, MIN_WINDOW_MS, UNMEASURED } from './cpu-ceiling.ts';
import { CHARGE_HOLDS_MS, HostReadings, READING_EVERY_MS, SHARE_START_MS, type HeavyShare } from './host-readings.ts';
import type { CommitCharge } from './memory.ts';
import { READ_GAP_MS } from './memory-gate.ts';

const START = Date.parse('2030-01-08T10:00:00Z');
const WINDOW_MS = 2 * READ_GAP_MS;
const CHARGE: CommitCharge = { usedMb: 30_000, limitMb: 32_000 };

function world() {
  const clock = new FakeClock(START);
  const memory = new FakeHostMemory().lists([], CHARGE);
  const cpu = new FakeHostCpu(40);
  return { clock, memory, cpu, readings: new HostReadings({ memory, cpu, clock, sleep: clock.sleep }) };
}

/** A heavy share of another process, taken `ms` after the start. */
const foreign = (ms: number): HeavyShare => ({ id: 'foreign', acquiredAt: new Date(START + ms).toISOString() });

describe('HostReadings: one window (T8438)', () => {
  it('reads free memory three times and the CPU twice over the same two seconds, the least free memory counting', async () => {
    const { clock, memory, cpu, readings } = world();
    memory.readsFree(9000, 7000, 8000);
    assert.deepEqual(await readings.take(), { beganAt: START, freeMb: 7000, idlePct: 40, load: UNMEASURED });
    assert.deepEqual(clock.sleeps, [READ_GAP_MS, READ_GAP_MS]);
    assert.equal(WINDOW_MS, CPU_READ_GAP_MS, 'no shorter than the gap the CPU gate reads over');
    assert.equal(cpu.reads, 2);
    assert.equal(memory.commitReads, 0);
  });

  it("takes the CPU ceiling's part over the same two seconds, with a kept sample to compare with and with none", async () => {
    const clock = new FakeClock(START);
    const cpu = new FakeCpuCounters(clock, 60);
    const memory = new FakeHostMemory();
    // Its sleep ends in time, where the clock's own would pass the first gap before the ceiling reads.
    const { sleep } = new RunningTimers(clock);
    const ceiling = new CpuCeiling('/kit/host.lock', 95, { cpu, files: new MemoryFiles({}, clock), clock, sleep });
    const readings = new HostReadings({ memory, cpu, clock, sleep, ceiling });
    const first = await readings.take();
    assert.deepEqual([first.idlePct, first.load], [40, { kind: 'measured', busyPct: 60, showsBefore: START + WINDOW_MS - MIN_WINDOW_MS }]);
    assert.deepEqual(clock.sleeps, [READ_GAP_MS, READ_GAP_MS], 'the ceiling waits no time of its own');
    clock.advance(MIN_WINDOW_MS);
    const second = await readings.take();
    assert.deepEqual(second.load, { kind: 'measured', busyPct: 60, showsBefore: START });
    assert.equal(clock.now(), START + MIN_WINDOW_MS + 2 * WINDOW_MS);
  });

  it('is one window for all who ask while it is taken', async () => {
    const { cpu, readings } = world();
    const [first, second] = await Promise.all([readings.take(), readings.take()]);
    assert.equal(first, second);
    assert.equal(cpu.reads, 2);
    assert.notEqual(await readings.take(), first);
  });

  it('is taken afresh after one that failed', async () => {
    const { clock, memory, cpu } = world();
    let refused = true;
    const sleep = async (ms: number): Promise<void> => {
      if (refused) {
        refused = false;
        throw new Error('no timer');
      }
      await clock.sleep(ms);
    };
    const readings = new HostReadings({ memory, cpu, clock, sleep });
    await assert.rejects(readings.take(), /no timer/);
    assert.equal(readings.current, undefined);
    assert.equal((await readings.take()).freeMb, 8000);
  });
});

describe('HostReadings: when a reading is due (T8438)', () => {
  it('is due at once with none yet, then every five seconds from the start of the last', async () => {
    const { clock, readings } = world();
    assert.deepEqual([readings.current, readings.dueInMs()], [undefined, 0]);
    const reading = await readings.take();
    assert.deepEqual([readings.current, readings.dueInMs()], [reading, READING_EVERY_MS - WINDOW_MS]);
    clock.advance(READING_EVERY_MS - WINDOW_MS);
    assert.deepEqual([readings.current, readings.dueInMs()], [undefined, 0]);
  });

  it('costs a step that waits ten minutes 120 readings, and no read of the commit charge', async () => {
    const { clock, memory, cpu, readings } = world();
    while (clock.now() < START + 10 * 60_000) {
      await readings.take();
      clock.advance(readings.dueInMs());
    }
    assert.equal(cpu.reads, 2 * 120);
    assert.equal(memory.commitReads, 0);
  });

  it('is due at once after a step ended, the last one still good to let a step in', async () => {
    const { readings } = world();
    const reading = await readings.take();
    readings.ended('any');
    assert.deepEqual([readings.current, readings.dueInMs()], [reading, 0]);
    await readings.take();
    assert.equal(readings.dueInMs(), READING_EVERY_MS - WINDOW_MS);
  });

  it('is due at once when the clock was set back', async () => {
    const { clock, readings } = world();
    await readings.take();
    clock.advance(-60_000);
    assert.deepEqual([readings.current, readings.dueInMs()], [undefined, 0]);
  });
});

describe('HostReadings: one heavy step a reading (T8438)', () => {
  it('serves a heavy step with no other let in', async () => {
    const { readings } = world();
    assert.equal(readings.servesHeavy(await readings.take(), []), true);
  });

  it('serves the next only when it began after the command of the one before did', async () => {
    const { clock, readings } = world();
    const first = await readings.take();
    readings.letInHeavy('own');
    assert.equal(readings.servesHeavy(first, []), false, 'the step it let in does not show in it');
    assert.equal(readings.servesHeavy(await readings.take(), []), false, 'the command has not begun');
    const early = await readings.take();
    clock.advance(1);
    readings.began('own');
    assert.equal(readings.servesHeavy(early, []), false);
    assert.equal(readings.servesHeavy(await readings.take(), []), true);
  });

  it('goes by the first time a step told that its command began', async () => {
    const { clock, readings } = world();
    readings.letInHeavy('own');
    readings.began('own');
    const reading = await readings.take();
    clock.advance(1);
    readings.began('own');
    assert.equal(readings.servesHeavy(reading, []), true);
  });

  it('serves the next after the one before ended, also when its command never began', async () => {
    const { clock, readings } = world();
    const first = await readings.take();
    readings.letInHeavy('own');
    clock.advance(1);
    readings.ended('own');
    assert.equal(readings.servesHeavy(first, []), false);
    assert.equal(readings.servesHeavy(await readings.take(), []), true);
  });

  it('is still used up by a step that began and ended since', async () => {
    const { readings } = world();
    const first = await readings.take();
    readings.letInHeavy('own');
    readings.began('own');
    readings.ended('own');
    assert.equal(readings.servesHeavy(first, []), false);
  });

  it('serves beside a heavy step of another process once it began two seconds after that share was taken', async () => {
    const { clock, readings } = world();
    const early = await readings.take();
    assert.equal(readings.servesHeavy(early, [foreign(0)]), false);
    assert.equal(SHARE_START_MS, clock.now() - START);
    assert.equal(readings.servesHeavy(await readings.take(), [foreign(0)]), true);
    assert.equal(readings.servesHeavy(await readings.take(), [foreign(0), foreign(3_000)]), false, 'each share counts');
  });

  it('goes by the command, not the share, for a step of this process', async () => {
    const { clock, readings } = world();
    readings.letInHeavy('own');
    clock.advance(SHARE_START_MS);
    assert.equal(readings.servesHeavy(await readings.take(), [{ id: 'own', acquiredAt: new Date(START).toISOString() }]), false);
  });

  it('is not used up by a step that is not heavy', async () => {
    const { readings } = world();
    const reading = await readings.take();
    readings.began('small');
    readings.ended('small');
    assert.equal(readings.servesHeavy(reading, []), true);
  });
});

describe('HostReadings: the commit charge (T8438)', () => {
  it('holds steps back for thirty seconds on one read', async () => {
    const { clock, memory, readings } = world();
    assert.equal(readings.holdingCharge, undefined);
    assert.deepEqual(await readings.readCharge(), CHARGE);
    clock.advance(CHARGE_HOLDS_MS - 1);
    assert.deepEqual(readings.holdingCharge, CHARGE);
    clock.advance(1);
    assert.equal(readings.holdingCharge, undefined);
    assert.equal(memory.commitReads, 1);
  });

  it('holds no step back once a step ended, also one that ended during the read', async () => {
    const { clock, readings } = world();
    await readings.readCharge();
    clock.advance(1);
    readings.ended('any');
    assert.equal(readings.holdingCharge, undefined);
    const read = readings.readCharge();
    clock.advance(1);
    readings.ended('any');
    await read;
    assert.equal(readings.holdingCharge, undefined);
  });

  it('tells until when it holds steps back, and nothing once it holds none', async () => {
    const { clock, readings } = world();
    assert.equal(readings.chargeHoldsUntil, undefined, 'before the first read');
    await readings.readCharge();
    clock.advance(CHARGE_HOLDS_MS - 1);
    assert.equal(readings.chargeHoldsUntil, START + CHARGE_HOLDS_MS);
    clock.advance(1);
    assert.equal(readings.chargeHoldsUntil, undefined, 'once it ran out');
    await readings.readCharge();
    clock.advance(1);
    readings.ended('any');
    assert.equal(readings.chargeHoldsUntil, undefined, 'once a step ended');
  });

  it('is read anew each time it is asked for', async () => {
    const { memory, readings } = world();
    await readings.readCharge();
    await readings.readCharge();
    assert.equal(memory.commitReads, 2);
  });

  it('is undefined on a host that gives none', async () => {
    const { memory, readings } = world();
    memory.lists([]);
    assert.equal(await readings.readCharge(), undefined);
    assert.equal(readings.holdingCharge, undefined);
    assert.equal(readings.chargeHoldsUntil, undefined);
  });
});
