import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { CPU_READ_GAP_MS, type HostCpu } from './cpu.ts';
import { CpuCeiling, heavyStart, LIGHT_START, MAX_WINDOW_MS, MIN_WINDOW_MS, type CpuReading } from './cpu-ceiling.ts';

const LOCK = '/locks/host.lock';
const SAMPLES = `${LOCK}.cpu-samples`;
const STARTS = `${LOCK}.cpu-starts`;
const MAX_PCT = 95;
const SECOND_MS = 1_000;

/** A host up for 100 s, `busyPct` busy, and a ceiling of its own for each process that asks. */
function hostAt(busyPct: number, files: MemoryFiles = new MemoryFiles()) {
  const clock = new FakeClock(1_000_000);
  const cpu = new FakeCpuCounters(clock, busyPct);
  clock.advance(100 * SECOND_MS);
  const ceilingOf = (host: HostCpu = cpu, maxPct: number = MAX_PCT): CpuCeiling => new CpuCeiling(LOCK, maxPct, { cpu: host, files, clock, sleep: clock.sleep });
  return { clock, cpu, files, ceilingOf };
}

function busyOf(reading: CpuReading): number | undefined {
  return reading.kind === 'measured' ? reading.busyPct : undefined;
}

/** Files that can be read and never written, as in a folder the process may not write in. */
class ReadOnlyFiles extends MemoryFiles {
  override async write(): Promise<void> {
    throw new Error('EACCES');
  }
}

describe('CpuCeiling: the reading (T8427)', () => {
  it('reads the CPU twice, a short gap apart, when no sample is stored', async () => {
    const { clock, cpu, ceilingOf } = hostAt(50);

    assert.equal(busyOf(await ceilingOf().measure()), 50);
    assert.deepEqual(clock.sleeps, [CPU_READ_GAP_MS]);
    assert.equal(cpu.reads, 2);
  });

  it('compares one read with a sample another process stored, without a wait, for the true average between them', async () => {
    const { clock, cpu, ceilingOf } = hostAt(50);
    await ceilingOf().measure();
    cpu.busy(80);
    clock.advance(18 * SECOND_MS);

    assert.equal(busyOf(await ceilingOf().measure()), 77, '2 s at 50% and 18 s at 80%');
    assert.deepEqual(clock.sleeps, [CPU_READ_GAP_MS]);
    assert.equal(cpu.reads, 3);
  });

  it('keeps a sample old enough for 20 callers a second apart, so none of them waits', async () => {
    const { clock, cpu, ceilingOf } = hostAt(40);
    await ceilingOf().measure();
    clock.advance(MIN_WINDOW_MS);
    for (let caller = 0; caller < 20; caller += 1) {
      assert.equal(busyOf(await ceilingOf().measure()), 40, `caller ${caller}`);
      clock.advance(SECOND_MS);
    }

    assert.deepEqual(clock.sleeps, [CPU_READ_GAP_MS], 'the first caller alone');
    assert.equal(cpu.reads, 2 + 20);
  });

  it('measures anew once the newest sample is too old to tell of the load now', async () => {
    const { clock, cpu, ceilingOf } = hostAt(100);
    await ceilingOf().measure();
    clock.advance(MAX_WINDOW_MS);
    cpu.busy(10);

    assert.equal(busyOf(await ceilingOf().measure()), 10);
    assert.equal(clock.sleeps.length, 2);
  });

  it('measures anew on a host started again since the sample', async () => {
    const { clock, cpu, ceilingOf } = hostAt(100);
    await ceilingOf().measure();
    cpu.reboot();
    cpu.busy(20);
    clock.advance(MIN_WINDOW_MS);

    assert.equal(busyOf(await ceilingOf().measure()), 20);
    assert.equal(clock.sleeps.length, 2);
  });

  const sound = { at: 1_080_000, cores: 8, idleMs: 0, totalMs: 0 };
  const unusable: readonly (readonly [string, string])[] = [
    ['a time ahead of now', JSON.stringify({ v: 1, samples: [{ ...sound, at: 9_000_000 }] })],
    ['a counter above the live one', JSON.stringify({ v: 1, samples: [{ ...sound, totalMs: 9_000_000 }] })],
    ['another count of cores', JSON.stringify({ v: 1, samples: [{ ...sound, cores: 4 }] })],
    ['a number that is not finite', '{"v":1,"samples":[{"at":1080000,"cores":8,"idleMs":0,"totalMs":1e999}]}'],
    ['another format', JSON.stringify({ v: 2, samples: [sound] })],
    ['no list of samples', JSON.stringify({ v: 1, samples: 'none' })],
    ['damaged text', '{"v":1,"samples":[{"at":10'],
  ];
  for (const [name, text] of unusable) {
    it(`measures anew beside a stored sample with ${name}`, async () => {
      const { clock, ceilingOf } = hostAt(50, new MemoryFiles({ [SAMPLES]: text }));

      assert.equal(busyOf(await ceilingOf().measure()), 50);
      assert.deepEqual(clock.sleeps, [CPU_READ_GAP_MS]);
    });
  }

  it('takes the sound sample those are made from', async () => {
    const { clock, ceilingOf } = hostAt(50, new MemoryFiles({ [SAMPLES]: JSON.stringify({ v: 1, samples: [sound] }) }));

    assert.equal(busyOf(await ceilingOf().measure()), 50);
    assert.deepEqual(clock.sleeps, []);
  });

  for (const [name, files] of [['no sample', new MemoryFiles()], ['a damaged one', new MemoryFiles({ [SAMPLES]: '{' })]] as const) {
    it(`never sleeps in a hook's glance with ${name}, and leaves a sample for the next`, async () => {
      const { clock, ceilingOf } = hostAt(70, files);

      assert.deepEqual(await ceilingOf().glance(), { kind: 'unmeasured' });
      clock.advance(MIN_WINDOW_MS);
      assert.equal(busyOf(await ceilingOf().glance()), 70);
      assert.deepEqual(clock.sleeps, []);
    });
  }
});

describe('CpuCeiling: a start (T8427)', () => {
  it('lets a start in at the limit and holds it above, naming what was measured', async () => {
    const at = hostAt(MAX_PCT).ceilingOf();
    const above = hostAt(MAX_PCT + 1).ceilingOf();

    assert.deepEqual(await at.admit(await at.measure(), LIGHT_START), { kind: 'room' });
    assert.deepEqual(await above.admit(await above.measure(), LIGHT_START), { kind: 'full', busyPct: 96, startingCores: 0, maxPct: 95 });
  });

  it('lets in as many starts on one reading as their cores fit, with no gap between them', async () => {
    const { clock, ceilingOf } = hostAt(50);
    const reading = await ceilingOf().measure();
    for (const nth of ['first', 'second', 'third']) {
      assert.deepEqual(await ceilingOf().admit(reading, LIGHT_START), { kind: 'room' }, nth);
    }

    assert.deepEqual(await ceilingOf().admit(reading, LIGHT_START), { kind: 'full', busyPct: 50, startingCores: 3, maxPct: 95 });
    assert.equal(clock.sleeps.length, 1);
  });

  it('lets one start at a time into a nearly full host, the next once a reading shows the one before', async () => {
    const { clock, ceilingOf } = hostAt(90);
    const next = async (): Promise<string> => {
      const ceiling = ceilingOf();
      return (await ceiling.admit(await ceiling.measure(), LIGHT_START)).kind;
    };

    assert.equal(await next(), 'room');
    clock.advance(9 * SECOND_MS);
    assert.equal(await next(), 'full', 'its window began before that start');
    clock.advance(11 * SECOND_MS);
    assert.equal(await next(), 'room');
  });

  it('admits one heavy step a reading, however idle the host, and light starts beside it', async () => {
    const { ceilingOf } = hostAt(0);
    const reading = await ceilingOf().measure();

    assert.equal((await ceilingOf().admit(reading, heavyStart(2))).kind, 'room');
    assert.equal((await ceilingOf().admit(reading, heavyStart(2))).kind, 'full');
    assert.equal((await ceilingOf().admit(reading, LIGHT_START)).kind, 'room');
  });

  it('counts a start of a moment ago though two reads close together began after it', async () => {
    const { clock, ceilingOf } = hostAt(0);
    await ceilingOf().admit(await ceilingOf().measure(), heavyStart(7));
    clock.advance(SECOND_MS);
    const reading = await ceilingOf().measure();

    assert.equal(clock.sleeps.length, 2, 'no sample is old enough yet');
    assert.deepEqual(await ceilingOf().admit(reading, LIGHT_START), { kind: 'full', busyPct: 0, startingCores: 7, maxPct: 95 });
  });

  it('leaves out a listed start dated ahead of now, or that is none', async () => {
    const starts = [{ at: 9_000_000, cores: 8, heavy: true }, { at: 1_099_000, cores: 'all', heavy: true }];
    const { ceilingOf } = hostAt(90, new MemoryFiles({ [STARTS]: JSON.stringify({ v: 1, starts }) }));

    assert.equal((await ceilingOf().admit(await ceilingOf().measure(), heavyStart(1))).kind, 'room');
  });

  it('holds nothing when the counters stand still', async () => {
    const { ceilingOf } = hostAt(100);
    const ceiling = ceilingOf({ times: () => ({ idleMs: 500, totalMs: 1_000 }), cores: () => 8 });
    const reading = await ceiling.measure();

    assert.deepEqual(reading, { kind: 'unmeasured' });
    assert.deepEqual(await ceiling.admit(reading, LIGHT_START), { kind: 'room' });
  });

  it('goes by the live counters where its files can be neither read nor written', async () => {
    const files = new ReadOnlyFiles();
    files.denyRead(SAMPLES);
    files.denyRead(STARTS);
    const { cpu, ceilingOf } = hostAt(50, files);

    assert.equal((await ceilingOf().admit(await ceilingOf().measure(), LIGHT_START)).kind, 'room');
    cpu.busy(100);
    assert.equal((await ceilingOf().admit(await ceilingOf().measure(), LIGHT_START)).kind, 'full');
  });

  it('reads and writes nothing at 100, which turns it off', async () => {
    const { cpu, files, clock, ceilingOf } = hostAt(100);
    const off = ceilingOf(cpu, 100);

    assert.deepEqual(await off.measure(), { kind: 'unmeasured' });
    assert.deepEqual(await off.glance(), { kind: 'unmeasured' });
    assert.deepEqual(await off.admit({ kind: 'measured', busyPct: 100, showsBefore: 0 }, LIGHT_START), { kind: 'room' });
    assert.deepEqual([cpu.reads, files.paths(), clock.sleeps], [0, [], []]);
  });
});

describe("CpuCeiling: a step's workers (T8427)", () => {
  const limits: readonly (readonly [string, number, number, number, number | undefined])[] = [
    ['all but one of 8 cores at 95', 8, 95, 7, 7],
    ['half of them at 50', 8, 50, 4, 4],
    ['one of 2 cores, never none', 2, 50, 1, 1],
    ['the only core there is, which is no cap', 1, 95, 1, undefined],
    ['every core at 100, which is no cap', 8, 100, 8, undefined],
  ];
  for (const [label, cores, maxPct, most, cap] of limits) {
    it(`lets a step run on ${label}`, () => {
      const { clock, ceilingOf } = hostAt(0);
      const ceiling = ceilingOf(new FakeCpuCounters(clock, 0, cores), maxPct);

      assert.deepEqual([ceiling.maxWorkers(), ceiling.workerCap()], [most, cap]);
    });
  }
});
