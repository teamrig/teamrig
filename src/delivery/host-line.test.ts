import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeFolderSignals } from '../testing/fake-folder-signals.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakeTimers } from '../testing/fake-timers.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { SettableAdmission } from '../testing/fixed-admission.ts';
import { MemoryFiles, normalisePath } from '../testing/memory-files.ts';
import { WatchedFiles } from '../testing/watched-files.ts';
import type { AdmissionRules } from './admission.ts';
import { EMPTY_TURNS, turnsText } from './class-turns.ts';
import { CpuCeiling, LIGHT_START } from './cpu-ceiling.ts';
import { HostLine, UNREADABLE_GRACE_MS, type LineView } from './host-line.ts';
import type { HostLockInfo, HostShare, LockWaiter, TicketRequest } from './host-lock.ts';
import { HostReadings } from './host-readings.ts';
import { WHOLE_LOOK_MS, type Judgement, type KeptStep, type StepOutcome } from './line-keeper.ts';
import { stored } from './lock-records.ts';
import type { LoadingTab } from './memory-gate.ts';

const LOCK = join('state', 'host.lock');
const QUEUE = `${LOCK}.queue`;
const SHARED = `${LOCK}.shared`;
const TURNS = `${LOCK}.turns.json`;
const CPU_STARTS = `${LOCK}.cpu-starts`;
const LATER = '2030-01-08T12:00:00.000Z';
const PAST = '2030-01-08T09:59:00.000Z';
const PIPELINE: AdmissionRules = { mode: 'pipeline', agingMinutes: 0, memoryPassMinutes: 15, perSessionRunning: 2, maxHeavyParallel: 2, maxSmallParallel: 4, defaultClass: 'Improvements' };
const SERIAL: AdmissionRules = { ...PIPELINE, mode: 'serial' };

const ticketName = (id: string): string => `${String(Date.parse('2030-01-08T09:00:00Z')).padStart(15, '0')}-${id}.json`;
const ticketPath = (id: string): string => join(QUEUE, ticketName(id));
const sharePath = (id: string): string => join(SHARED, `${id}.json`);

function lock(id: string, over: Partial<HostLockInfo> = {}): HostLockInfo {
  return { id, pid: 1, session: 'po', purpose: 'merge', acquiredAt: '2030-01-08T09:30:00.000Z', expiresAt: LATER, ...over };
}

function share(id: string, over: Partial<HostShare> = {}): HostShare {
  return { ...lock(id), reserveMb: 100, ...over };
}

function ticket(id: string, over: Partial<LockWaiter> = {}): LockWaiter {
  return { id, pid: 1, session: 'po', purpose: 'test', arrivedAt: '2030-01-08T09:00:00.000Z', expiresAt: LATER, ...over };
}

function asking(workClass: string, priority: number): TicketRequest {
  return { kind: 'test', task: 'T1', priority, class: workClass, classPct: 50, needMb: 100, heavy: true, exclusive: false };
}

/** Readings that note whose end they were told. */
class NotedReadings extends HostReadings {
  readonly told: string[] = [];

  override ended(id: string): void {
    this.told.push(id);
    super.ended(id);
  }
}

/** A step that never takes its turn, and keeps each view it was judged by. */
class Onlooker implements KeptStep<LineView> {
  readonly ticket: string;
  readonly views: LineView[] = [];
  private readonly onReading: boolean;

  constructor(id: string, onReading: boolean = false) {
    this.ticket = ticketName(id);
    this.onReading = onReading;
  }

  judge(view: LineView): Judgement {
    this.views.push(view);
    return { kind: 'waits', onReading: this.onReading };
  }

  take(): Promise<StepOutcome> {
    return Promise.reject(new Error('it is never ready'));
  }

  stillWaits(): Promise<StepOutcome> {
    return Promise.resolve('waits');
  }

  dueAt(): number {
    return Number.POSITIVE_INFINITY;
  }

  isPastDeadline(): boolean {
    return false;
  }

  withdrawn(): Promise<void> {
    return Promise.resolve();
  }

  quit(): Promise<void> {
    return Promise.resolve();
  }
}

interface WorldOptions {
  readonly rules?: AdmissionRules;
  readonly tabs?: readonly LoadingTab[];
  readonly withReadings?: boolean;
}

function world({ rules, tabs = [], withReadings = true }: WorldOptions = {}) {
  const clock = new FakeClock('2030-01-08T10:00:00Z');
  const memory = new MemoryFiles({}, clock);
  const faulty = new FaultyFiles(memory);
  const files = new WatchedFiles(faulty);
  const signals = new FakeFolderSignals();
  const timers = new FakeTimers(clock);
  const gone = new Set<number>();
  const admission = rules === undefined ? undefined : new SettableAdmission(rules);
  const readings = new NotedReadings({ memory: new FakeHostMemory(), cpu: new FakeHostCpu(), clock, sleep: clock.sleep });
  const ceiling = new CpuCeiling(LOCK, 95, { cpu: new FakeHostCpu(), files, clock, sleep: clock.sleep });
  const seen = { tabReads: 0 };
  const host = new HostLine(LOCK, {
    files,
    clock,
    alive: (pid) => !gone.has(pid),
    signals,
    timers,
    readings: withReadings ? readings : undefined,
    ceiling,
    admission,
    loading: () => {
      seen.tabReads += 1;
      return Promise.resolve(tabs);
    },
    tell: () => {},
  });
  /** The line as a step about to take its turn reads it. */
  const view = async (): Promise<LineView> => {
    const found = await host.viewToTake();
    assert.ok(found !== undefined, 'the line can be read');
    return found;
  };
  return { clock, memory, faulty, files, signals, timers, gone, admission, readings, ceiling, seen, host, view };
}

const idsOf = ({ order }: LineView): string[] => order.map(({ waiter }) => waiter.id);

describe('HostLine: the order of the line (T8438)', () => {
  it('puts a p0 step first, then the class with the least turn, and names the classes in line', async () => {
    const { memory, view } = world({ rules: PIPELINE });
    await memory.write(TURNS, turnsText({ ...EMPTY_TURNS, classes: new Map([['Improvements', 50], ['Roadmap', 10]]) }));
    await memory.write(ticketPath('a'), stored(ticket('a', { request: asking('Improvements', 1) })));
    await memory.write(ticketPath('b'), stored(ticket('b', { request: asking('Roadmap', 1) })));
    await memory.write(ticketPath('c'), stored(ticket('c', { request: asking('Improvements', 0) })));
    const found = await view();
    assert.deepEqual(idsOf(found), ['c', 'b', 'a']);
    assert.deepEqual(found.turns?.waiting, new Set(['Improvements', 'Roadmap']));
  });

  it('keeps arrival order in serial mode and with no rules, and reads no class turns there', async () => {
    for (const rules of [SERIAL, undefined]) {
      const { memory, files, view } = world(rules === undefined ? {} : { rules });
      await memory.write(ticketPath('a'), stored(ticket('a', { request: asking('Improvements', 3) })));
      await memory.write(ticketPath('b'), stored(ticket('b', { request: asking('Improvements', 0) })));
      const found = await view();
      assert.deepEqual([idsOf(found), found.turns, found.rules], [['a', 'b'], undefined, rules]);
      const turnsFiles = [normalisePath(TURNS), normalisePath(`${LOCK}.ended`)];
      assert.deepEqual(files.touched().filter((path) => turnsFiles.includes(path)), []);
    }
  });

  it('reads the rules at a whole look only, and orders by the last ones after a change', async () => {
    const { memory, signals, timers, admission, host } = world({ rules: SERIAL });
    assert.ok(admission !== undefined);
    await memory.write(ticketPath('a'), stored(ticket('a', { request: asking('Improvements', 3) })));
    const step = new Onlooker('a');
    void host.keep(step);
    await timers.advance(1_000);
    admission.set(PIPELINE);
    await memory.write(ticketPath('b'), stored(ticket('b', { request: asking('Improvements', 0) })));
    signals.change(QUEUE, ticketName('b'));
    await timers.advance(1_000);
    assert.deepEqual([admission.reads, step.views.at(-1)?.order.map(({ waiter }) => waiter.id)], [1, ['a', 'b']]);
    await timers.advance(WHOLE_LOOK_MS);
    assert.deepEqual([admission.reads, step.views.at(-1)?.order.map(({ waiter }) => waiter.id)], [2, ['b', 'a']]);
  });

  it('puts a step that ages past another before it at the next whole look, though nothing changed', async () => {
    const { memory, files, timers, host } = world({ rules: { ...PIPELINE, agingMinutes: 10 } });
    await memory.write(ticketPath('a'), stored(ticket('a', { arrivedAt: '2030-01-08T09:50:20.000Z', request: asking('Improvements', 2) })));
    await memory.write(ticketPath('b'), stored(ticket('b', { arrivedAt: '2030-01-08T09:55:00.000Z', request: asking('Improvements', 1) })));
    const step = new Onlooker('a');
    void host.keep(step);
    await timers.advance(1_000);
    assert.deepEqual(step.views.map(idsOf).at(-1), ['b', 'a']);
    await timers.advance(WHOLE_LOOK_MS);
    assert.deepEqual(step.views.map(idsOf).at(-1), ['a', 'b']);
    assert.deepEqual(files.written(), []);
  });

  it('reads the loading tabs and the starts the CPU ceiling counts once a look, however many steps wait', async () => {
    const tabs = [{ needMb: 300, needCommittedMb: 400 }];
    const { clock, memory, files, timers, ceiling, seen, host } = world({ tabs });
    const start = { ...LIGHT_START, at: clock.now() };
    await ceiling.note(LIGHT_START);
    const steps = ['a', 'b', 'c'].map((id) => new Onlooker(id));
    for (const id of ['a', 'b', 'c']) {
      await memory.write(ticketPath(id), stored(ticket(id)));
    }
    steps.forEach((step) => void host.keep(step));
    await timers.advance(1_000);
    const startReads = (): number => files.opened().filter((path) => path === normalisePath(CPU_STARTS)).length;
    const before = [seen.tabReads, startReads()];
    await timers.advance(WHOLE_LOOK_MS);
    assert.deepEqual([seen.tabReads, startReads()], before.map((reads) => reads + 1));
    assert.deepEqual(steps.map(({ views }) => [views.at(-1)?.tabs, views.at(-1)?.starts]), steps.map(() => [tabs, [start]]));
  });
});

describe('HostLine: who holds the host (T8438)', () => {
  it('names a live holder, with the shares it waits for only when its teamrig waits for them', async () => {
    const { memory, view } = world();
    await memory.write(sharePath('s'), stored(share('s')));
    await memory.write(LOCK, stored(lock('old')));
    assert.deepEqual((await view()).lock, { kind: 'held', info: lock('old') });
    await memory.write(LOCK, stored(lock('new', { kit: '0.618.0' })));
    const found = await view();
    assert.deepEqual(found.lock, { kind: 'held', info: lock('new', { kit: '0.618.0' }), waitsFor: [share('s')] });
    assert.deepEqual(found.running.map(({ info }) => info.id), ['new', 's']);
  });

  it('names nobody for a lock whose process is gone or whose time ran out, and counts it as not running', async () => {
    const { memory, gone, view } = world();
    gone.add(7);
    for (const stale of [lock('dead', { pid: 7 }), lock('late', { expiresAt: PAST })]) {
      await memory.write(LOCK, stored(stale));
      const found = await view();
      assert.deepEqual([found.lock, found.running], [undefined, []]);
    }
  });

  it('lets a lock file that is no lock go 10 s after its text was first seen, a new text counted anew', async () => {
    const { clock, memory, view } = world();
    await memory.write(LOCK, '{');
    const first = clock.now();
    const found = await view();
    assert.deepEqual([found.lock, found.removeUnknownAt], [{ kind: 'unknown' }, first + UNREADABLE_GRACE_MS]);
    clock.advance(3_000);
    assert.equal((await view()).removeUnknownAt, first + UNREADABLE_GRACE_MS);
    await memory.write(LOCK, '{"id"');
    assert.equal((await view()).removeUnknownAt, clock.now() + UNREADABLE_GRACE_MS);
    await memory.remove(LOCK);
    const free = await view();
    assert.deepEqual([free.lock, free.removeUnknownAt], [undefined, undefined]);
  });

  it('counts a lock file that is no lock anew once no step was there to see it', async () => {
    const { clock, memory, timers, host, view } = world();
    await memory.write(LOCK, '{');
    await view();
    clock.advance(60_000);
    await memory.write(ticketPath('a'), stored(ticket('a')));
    const step = new Onlooker('a');
    const keptAt = clock.now();
    void host.keep(step);
    await timers.advance(0);
    assert.equal(step.views[0]?.removeUnknownAt, keptAt + UNREADABLE_GRACE_MS);
  });
});

describe('HostLine: the ends the readings are told (T8438)', () => {
  it('tells the end of a share and of the lock holder, each once', async () => {
    const { memory, readings, view } = world();
    await memory.write(LOCK, stored(lock('whole')));
    await memory.write(sharePath('s'), stored(share('s')));
    await view();
    assert.deepEqual(readings.told, []);
    await memory.remove(sharePath('s'));
    await view();
    await memory.remove(LOCK);
    await view();
    await view();
    assert.deepEqual(readings.told, ['s', 'whole']);
  });

  it('tells the end of a heavy step let in that no look ever saw, so the next heavy step may start', async () => {
    const { clock, readings, host, view } = world();
    host.letIn('h', true);
    clock.advance(1_000);
    assert.equal(readings.servesHeavy(await readings.take(), []), false);
    await view();
    assert.deepEqual(readings.told, ['h']);
    clock.advance(1_000);
    assert.equal(readings.servesHeavy(await readings.take(), []), true);
  });

  it('holds no later heavy step for a small one let in', async () => {
    const { readings, host } = world();
    host.letIn('small', false);
    assert.equal(readings.servesHeavy(await readings.take(), []), true);
  });

  it('keeps a step that waits on a reading where there are none', async () => {
    const { memory, timers, host } = world({ withReadings: false });
    await memory.write(ticketPath('a'), stored(ticket('a')));
    const ends: string[] = [];
    const step = new Onlooker('a', true);
    host.keep(step).then(() => ends.push('over'), () => ends.push('failed'));
    await timers.advance(2 * WHOLE_LOOK_MS);
    assert.deepEqual(ends, []);
    assert.ok(step.views.length >= 3);
  });
});

describe('HostLine: the line of a step taking its turn (T8438)', () => {
  it('gives no line while a share cannot be read', async () => {
    const { memory, faulty, host } = world();
    await memory.write(sharePath('s'), stored(share('s')));
    faulty.fail('read', sharePath('s'), systemError('EBUSY', 'busy'));
    assert.equal(await host.viewToTake(), undefined);
    faulty.mend('read', sharePath('s'));
    assert.deepEqual((await host.viewToTake())?.shares, [share('s')]);
  });

  it('leaves the tickets of its own steps in line past their time, and removes those of others', async () => {
    const { memory, timers, host, view } = world();
    await memory.write(ticketPath('mine'), stored(ticket('mine', { expiresAt: PAST })));
    void host.keep(new Onlooker('mine'));
    await timers.advance(0);
    await memory.write(ticketPath('other'), stored(ticket('other', { expiresAt: PAST })));
    assert.deepEqual(idsOf(await view()), ['mine']);
    assert.equal(memory.get(ticketPath('other')), undefined);
  });
});
