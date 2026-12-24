import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { CPU_READ_GAP_MS, CpuGate, idlePctBetween, idlePctOver, nodeHostCpu, startIdleOf, type CpuFit, type CpuGateConfig, type CpuTimes, type HostCpu, type StartIdleCpu } from './cpu.ts';

/** The gate's keys in these specs: the config defaults, with no all-core kind. */
const GATE: CpuGateConfig = { heavyIdleCpuPct: 25, busyIdleCpuPct: 10, cpuWaitMinutes: 5, allCoreKinds: [] };

describe('CpuGate', () => {
  it('finds room when the idle share between two reads reaches the need', async () => {
    const clock = new FakeClock();
    const cpu = new FakeHostCpu(25);

    const look = await new CpuGate(cpu, clock.sleep, GATE).look();

    assert.deepEqual(look, { kind: 'room', idlePct: 25 });
    assert.deepEqual(clock.sleeps, [CPU_READ_GAP_MS]);
    assert.equal(cpu.reads, 2);
  });

  it('holds a step back on a host busier than the need, naming the idle share and the need', async () => {
    const look = await new CpuGate(new FakeHostCpu(24), new FakeClock().sleep, GATE).look();

    assert.deepEqual(look, { kind: 'cpu', key: 'heavyIdleCpuPct', idlePct: 24, needPct: 25 });
  });

  it('reads each look afresh, so a host that calms down lets the step in', async () => {
    const gate = new CpuGate(new FakeHostCpu(80).idles(5, 10), new FakeClock().sleep, GATE);

    assert.equal((await gate.look()).kind, 'cpu');
    assert.equal((await gate.look()).kind, 'cpu');
    assert.deepEqual(await gate.look(), { kind: 'room', idlePct: 80 });
  });

  it('lets every step in unread when the need is 0 (the gate off)', async () => {
    const clock = new FakeClock();
    const cpu = new FakeHostCpu(0);

    assert.deepEqual(await new CpuGate(cpu, clock.sleep, { ...GATE, heavyIdleCpuPct: 0 }).look(), { kind: 'room' });
    assert.equal(cpu.reads, 0);
    assert.deepEqual(clock.sleeps, []);
  });

  it('finds room when the CPU time did not move between the reads, as nothing shows the host busy', async () => {
    const still: HostCpu = { times: (): CpuTimes => ({ idleMs: 500, totalMs: 1000 }), cores: () => 8 };

    assert.deepEqual(await new CpuGate(still, new FakeClock().sleep, GATE).look(), { kind: 'room' });
  });

  it('needs only busyIdleCpuPct in a busy look, naming its key, for the config\'s wait at most (T7734)', async () => {
    const gate = new CpuGate(new FakeHostCpu(10).idles(9), new FakeClock().sleep, GATE);

    assert.deepEqual(await gate.busyLook(), { kind: 'cpu', key: 'busyIdleCpuPct', idlePct: 9, needPct: 10 });
    assert.deepEqual(await gate.busyLook(), { kind: 'room', idlePct: 10 });
    assert.equal(gate.busyWaitMs, 5 * 60_000);
  });

  for (const off of [{ heavyIdleCpuPct: 0 }, { busyIdleCpuPct: 0 }]) {
    it(`reads no CPU in a busy look with ${JSON.stringify(off)} (T7734)`, async () => {
      const cpu = new FakeHostCpu(0);

      assert.equal((await new CpuGate(cpu, new FakeClock().sleep, { ...GATE, ...off }).busyLook()).kind, 'room');
      assert.equal(cpu.reads, 0);
    });
  }

  const fits: readonly (readonly [string, number, number, Partial<CpuGateConfig>, CpuFit | undefined])[] = [
    ['the idle cores, its limit stretched by the cores it goes without', 20, 24, {}, { workers: 4, stretch: 3 }],
    ['a stretch under the most when enough cores are idle', 50, 8, { heavyIdleCpuPct: 60 }, { workers: 4, stretch: 2 }],
    ['one worker at least on a host with nothing idle', 0, 8, {}, { workers: 1, stretch: 3 }],
    ['one worker and no stretch on a single core', 0, 1, {}, { workers: 1, stretch: 1 }],
    ['nothing from heavyIdleCpuPct idle on', 25, 8, {}, undefined],
    ['nothing with the gate off', 0, 8, { heavyIdleCpuPct: 0 }, undefined],
  ];
  for (const [label, idlePct, cores, keys, fit] of fits) {
    it(`fits a step to ${label} (T7734)`, () => {
      const gate = new CpuGate(new FakeHostCpu(idlePct, cores), new FakeClock().sleep, { ...GATE, ...keys });

      assert.deepEqual(gate.startIdleOf({ kind: 'room', idlePct }), { startIdleCpuPct: idlePct, ...(fit === undefined ? {} : { fit }) });
    });
  }

  it('fits no step whose look measured nothing, nor one that took no look (T7734)', () => {
    const gate = new CpuGate(new FakeHostCpu(0), new FakeClock().sleep, GATE);

    assert.deepEqual([gate.startIdleOf({ kind: 'room' }), gate.startIdleOf(undefined)], [{}, {}]);
  });

  it('says a step takes every core only for a listed kind, never for another or an unknown kind (T6513)', () => {
    const gate = new CpuGate(new FakeHostCpu(80), new FakeClock().sleep, { ...GATE, allCoreKinds: ['test', 'merge'] });

    assert.equal(gate.takesEveryCore('test'), true);
    assert.equal(gate.takesEveryCore('merge'), true);
    assert.equal(gate.takesEveryCore('build'), false);
    assert.equal(gate.takesEveryCore(undefined), false);
    assert.equal(new CpuGate(new FakeHostCpu(80), new FakeClock().sleep, GATE).takesEveryCore('test'), false);
  });
});

describe('idlePctBetween (T7734)', () => {
  it('is the share of CPU time idle between two reads, to a whole percent', () => {
    assert.equal(idlePctBetween({ idleMs: 1000, totalMs: 4000 }, { idleMs: 1333, totalMs: 5000 }), 33);
  });

  it('is undefined when the CPU time did not move', () => {
    assert.equal(idlePctBetween({ idleMs: 10, totalMs: 40 }, { idleMs: 10, totalMs: 40 }), undefined);
  });
});

describe('startIdleOf (T7734)', () => {
  it('hands on the idle share and the fit alone, each only when set', () => {
    const whole: StartIdleCpu = { startIdleCpuPct: 5, fit: { workers: 1, stretch: 3 } };

    assert.deepEqual(startIdleOf({ ...whole, ...{ kind: 'taken' } }), whole);
    assert.deepEqual(startIdleOf({ startIdleCpuPct: 40 }), { startIdleCpuPct: 40 });
    assert.deepEqual(startIdleOf({}), {});
  });
});

describe('idlePctOver (T7734)', () => {
  it('is the idle share between two reads one read gap apart', async () => {
    const clock = new FakeClock();
    const cpu = new FakeHostCpu(3);

    assert.equal(await idlePctOver(cpu, clock.sleep), 3);
    assert.deepEqual(clock.sleeps, [CPU_READ_GAP_MS]);
    assert.equal(cpu.reads, 2);
  });
});

describe('nodeHostCpu', () => {
  it('counts at least one core', () => {
    assert.ok(nodeHostCpu().cores() >= 1);
  });

  it('reads idle time no more than total time, both growing', () => {
    const cpu = nodeHostCpu();
    const first = cpu.times();
    const second = cpu.times();

    assert.ok(first.idleMs <= first.totalMs);
    assert.ok(second.totalMs >= first.totalMs);
    assert.ok(second.idleMs >= first.idleMs);
  });
});
