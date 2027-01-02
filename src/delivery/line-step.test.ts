import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { TimeZone } from '../core/zone.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { FakeFolderSignals } from '../testing/fake-folder-signals.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { FakeHostMemory, noLoadingTabs } from '../testing/fake-host-memory.ts';
import { FakeTimers } from '../testing/fake-timers.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { SettableAdmission } from '../testing/fixed-admission.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { ScriptedRequests } from '../testing/scripted-requests.ts';
import type { Files } from '../core/files.ts';
import type { AdmissionRules } from './admission.ts';
import { ADMIT_TTL_MS, AdmitFile } from './admit-file.ts';
import { parseTurns } from './class-turns.ts';
import { CpuGate } from './cpu.ts';
import { CpuCeiling } from './cpu-ceiling.ts';
import { HostLine, UNREADABLE_GRACE_MS } from './host-line.ts';
import { WaitReports, type AwayShare, type HostLockInfo, type HostShare, type LockWait, type LockWaiter, type Look, type StepAsk, type Taking, type TicketRequest } from './host-lock.ts';
import { CHARGE_HOLDS_MS, HostReadings, READING_EVERY_MS } from './host-readings.ts';
import { TICKET_GRACE_MS, ticketExpiry } from './line-order.ts';
import { LAST_READING_MS, LineStep, RETRY_MS, type StepHolder, type StepHolds } from './line-step.ts';
import { parseLock, parseShare, parseWaiter, stored } from './lock-records.ts';
import { MemoryGate } from './memory-gate.ts';
import { Patience } from './patience.ts';
import type { RequestSource } from './process-request.ts';

const LOCK = join('state', 'host.lock');
const QUEUE = `${LOCK}.queue`;
const SHARED = `${LOCK}.shared`;
const TURNS = `${LOCK}.turns.json`;
const AWAY = `${LOCK}.away`;
const ADMIT = `${LOCK}.admit`;
const START = '2030-01-08T10:00:00.000Z';
const LATER = '2030-01-08T12:00:00.000Z';
const MINUTE_MS = 60_000;
const TTL_MS = 20 * MINUTE_MS;
/** One reading of the host: the first look of a gated step finds none. */
const READING_MS = 2_000;
/** A change the signals tell is looked at within this. */
const HEARD_MS = 300;
const OTHER_PID = 99;
const PIPELINE: AdmissionRules = { mode: 'pipeline', agingMinutes: 0, memoryPassMinutes: 15, perSessionRunning: 2, maxHeavyParallel: 2, maxSmallParallel: 4, defaultClass: 'Improvements' };
const SERIAL: AdmissionRules = { ...PIPELINE, mode: 'serial' };
const SMALL: StepAsk = { need: { shares: true, reserveMb: 100 } };
const HEAVY: StepAsk = {};
const WHOLE: StepAsk = { exclusive: true };

const ticketName = (id: string, arrivedAt: string = '2030-01-08T09:00:00.000Z'): string => `${String(Date.parse(arrivedAt)).padStart(15, '0')}-${id}.json`;
const sharePath = (id: string): string => join(SHARED, `${id}.json`);
const awayPath = (id: string): string => join(AWAY, `${id}.json`);

function lock(id: string, over: Partial<HostLockInfo> = {}): HostLockInfo {
  return { id, pid: OTHER_PID, session: 'other', purpose: 'merge', acquiredAt: '2030-01-08T09:30:00.000Z', expiresAt: LATER, ...over };
}

function share(id: string, over: Partial<HostShare> = {}): HostShare {
  return { ...lock(id), reserveMb: 100, ...over };
}

function asking(priority: 0 | 1 | 2 | 3): TicketRequest {
  return { kind: 'test', task: 'T1', priority, class: 'Improvements', classPct: 50, needMb: 100, heavy: false, exclusive: false };
}

/** Host memory on which a spec may hold up, or act during, a read of the commit charge. */
class HookedMemory extends FakeHostMemory {
  beforeCommit: () => Promise<void> = () => Promise.resolve();

  override async commit(): ReturnType<FakeHostMemory['commit']> {
    await this.beforeCommit();
    return super.commit();
  }
}

/** The lock's own acts over the same files; it notes each hold renewed or given up. */
class NotedHolds implements StepHolds {
  readonly renewed: string[] = [];
  readonly dropped: string[] = [];
  /** Runs as a hold is being written, as another process acting at that moment. */
  onHold: () => Promise<void> = () => Promise.resolve();
  private readonly files: Files;
  private readonly clock: FakeClock;

  constructor(files: Files, clock: FakeClock) {
    this.files = files;
    this.clock = clock;
  }

  newLock({ id, session, purpose }: LockWaiter, { pid, awayMs, asked }: StepHolder): HostLockInfo {
    return {
      id,
      pid,
      session,
      purpose,
      acquiredAt: new Date(this.clock.now()).toISOString(),
      expiresAt: this.end(),
      ...(awayMs === undefined ? {} : { awayMs }),
      ...(asked === undefined ? {} : { asked }),
    };
  }

  async takeLock(waiter: LockWaiter, removeUnknown: boolean, holder: StepHolder): Promise<Look> {
    if (removeUnknown) {
      await this.files.remove(LOCK);
    }
    const taken = this.newLock(waiter, holder);
    if (!(await this.files.createExclusive(LOCK, stored(taken)))) {
      return { kind: 'busy', holder: { kind: 'unknown' } };
    }
    await this.onHold();
    return { kind: 'taken', lock: taken };
  }

  async removeUnknown(text: string): Promise<boolean> {
    return (await this.files.read(LOCK)) === text && this.files.remove(LOCK);
  }

  async renew(held: HostLockInfo): Promise<HostLockInfo> {
    const next = { ...held, expiresAt: this.end() };
    await this.files.write(LOCK, stored(next));
    this.renewed.push(held.id);
    return next;
  }

  async drop(id: string): Promise<boolean> {
    this.dropped.push(id);
    const text = await this.files.read(LOCK);
    if (text !== undefined && parseLock(text)?.id === id) {
      return this.files.remove(LOCK);
    }
    return this.files.remove(sharePath(id));
  }

  async startAway(waiter: LockWaiter, reserveMb: number): Promise<HostLockInfo> {
    const taken = this.newLock(waiter, { pid: waiter.pid });
    const away: AwayShare = { ...taken, reserveMb, heavy: true, whole: true, awayAt: taken.acquiredAt };
    await this.files.write(awayPath(taken.id), stored(away));
    await this.onHold();
    return taken;
  }

  dropAway(id: string): Promise<boolean> {
    this.dropped.push(id);
    return this.files.remove(awayPath(id));
  }

  private end(): string {
    return new Date(this.clock.now() + TTL_MS).toISOString();
  }
}

interface WorldOptions {
  readonly rules?: AdmissionRules;
  readonly start?: string;
  readonly memoryGate?: boolean;
  readonly cpuGate?: boolean;
  /** With it every start passes a CPU ceiling of 95% over a host that busy, its `host` the spec's to change. */
  readonly busyPct?: number | undefined;
  readonly requests?: RequestSource;
}

interface JoinOptions {
  readonly maxWaitMs?: number;
  readonly stop?: AbortSignal;
  readonly over?: Partial<LockWaiter>;
}

/** How a step's keeping stands. */
type Ending = { readonly kind: 'waits' } | { readonly kind: 'ended' } | { readonly kind: 'failed'; readonly error: unknown };

function world({ rules = PIPELINE, start = START, memoryGate = false, cpuGate = false, busyPct, requests }: WorldOptions = {}) {
  const clock = new FakeClock(start);
  const disk = new MemoryFiles({}, clock);
  const files = new FaultyFiles(disk);
  const signals = new FakeFolderSignals();
  const timers = new FakeTimers(clock);
  const memory = new HookedMemory();
  const cpu = new FakeHostCpu();
  const admission = new SettableAdmission(rules);
  const alive = (): boolean => true;
  const host = new FakeCpuCounters(clock, busyPct);
  const ceiling = busyPct === undefined ? undefined : new CpuCeiling(LOCK, 95, { cpu: host, files, clock, sleep: timers.sleep });
  const readings = new HostReadings({ memory, cpu, clock, sleep: timers.sleep, ceiling });
  const line = new HostLine(LOCK, { files, clock, alive, signals, timers, readings, ceiling, admission, loading: noLoadingTabs, tell: () => {} });
  const admit = new AdmitFile(ADMIT, { files, clock, pid: 1, alive });
  const holds = new NotedHolds(files, clock);
  const ports = {
    line,
    admit,
    holds,
    clock,
    pid: 1,
    memory: memoryGate ? new MemoryGate(memory, timers.sleep, { floorMb: 1000, heavyReserveMb: 500, commitMaxPct: 90 }, noLoadingTabs) : undefined,
    cpu: cpuGate ? new CpuGate(cpu, timers.sleep, { heavyIdleCpuPct: 50, allCoreKinds: [] }) : undefined,
    ceiling,
    requests,
  };

  /** Puts a step of this process in the line and has the line keep it. */
  const joins = async (id: string, ask: StepAsk, { maxWaitMs = 10 * MINUTE_MS, stop, over = {} }: JoinOptions = {}) => {
    const patience = new Patience(clock.now(), maxWaitMs);
    const waiter: LockWaiter = { id, pid: 1, session: 'po', purpose: 'test', arrivedAt: '2030-01-08T09:00:00.000Z', expiresAt: ticketExpiry(patience.deadline), ...over };
    const name = ticketName(id, waiter.arrivedAt);
    await line.line.tickets.add(name, waiter);
    const told: LockWait[] = [];
    const reports = new WaitReports((holder) => void told.push(holder), TimeZone.UTC);
    const step = new LineStep(ports, { ticket: { name, waiter }, ask, patience, reports, stop });
    let ending: Ending = { kind: 'waits' };
    void line.keep(step).then(
      () => {
        ending = { kind: 'ended' };
      },
      (error: unknown) => {
        ending = { kind: 'failed', error };
      },
    );
    const path = join(QUEUE, name);
    return {
      step,
      patience,
      told,
      path,
      causes: (): string[] => told.map(({ kind }) => kind),
      ending: (): Ending => ending,
      /** Its ticket as the line has it now; undefined once it left. */
      ticket: async (): Promise<LockWaiter | undefined> => {
        const text = await disk.read(path);
        return text === undefined ? undefined : parseWaiter(text);
      },
      /** Another process withdraws it. */
      withdraw: async (): Promise<void> => {
        await disk.remove(path);
        signals.change(QUEUE, name);
      },
    };
  };
  /** Another process's file `path` goes, and the signals tell it. */
  const goes = async (path: string): Promise<void> => {
    assert.ok(await disk.remove(path), `${path} was there`);
    signals.change(dirname(path), path.slice(dirname(path).length + 1));
  };
  /** Another process's step waits in line since `arrivedAt`; its ticket's path. */
  const waitsBefore = async (id: string, over: Partial<LockWaiter> = {}): Promise<string> => {
    const arrivedAt = '2030-01-08T08:00:00.000Z';
    const path = join(QUEUE, ticketName(id, arrivedAt));
    await disk.write(path, stored({ id, pid: OTHER_PID, session: 'other', purpose: 'test', arrivedAt, expiresAt: LATER, ...over }));
    return path;
  };
  return { clock, disk, files, signals, timers, memory, cpu, host, admission, readings, line, holds, joins, goes, waitsBefore };
}

type World = ReturnType<typeof world>;
type Joined = Awaited<ReturnType<World['joins']>>;
type Taken = Extract<Taking, { readonly kind: 'taken' }>;

function takenBy({ step, ending }: Joined): Taken {
  assert.deepEqual(ending(), { kind: 'ended' });
  const taking = step.outcome();
  assert.ok(taking.kind === 'taken', `the step is ${taking.kind}`);
  return taking;
}

/** What the refusal of a step that ran out of time names. */
function refusalOf({ step, ending }: Joined): LockWait {
  assert.deepEqual(ending(), { kind: 'ended' });
  const taking = step.outcome();
  assert.ok(taking.kind === 'busy', `the step is ${taking.kind}`);
  return taking.holder;
}

describe('LineStep: its turn (T8438)', () => {
  it('takes a share under its ticket id and leaves the line', async () => {
    const { disk, timers, joins } = world();
    const step = await joins('a', SMALL);
    await timers.advance(0);
    const { lock: held, sharing } = takenBy(step);
    assert.equal(held.id, 'a');
    assert.deepEqual(sharing, { others: [], heavy: false });
    assert.equal(parseShare((await disk.read(sharePath('a'))) ?? '')?.reserveMb, 100);
    assert.equal(await step.ticket(), undefined);
    assert.equal(await disk.read(ADMIT), undefined, 'the admit file is free again');
    assert.equal(await disk.read(LOCK), undefined);
    assert.deepEqual(step.causes(), []);
  });

  it('takes a heavy share for a step with no need, and the lock where the line has no pipeline', async () => {
    const pipeline = world();
    const heavy = await pipeline.joins('a', HEAVY);
    await pipeline.timers.advance(0);
    assert.equal(takenBy(heavy).sharing?.heavy, true);
    const serial = world({ rules: SERIAL });
    const whole = await serial.joins('a', HEAVY);
    await serial.timers.advance(0);
    assert.equal(takenBy(whole).sharing, undefined);
    assert.equal(parseLock((await serial.disk.read(LOCK)) ?? '')?.id, 'a');
  });

  it('opens its class charge, which a ticket with no request has none of', async () => {
    const { disk, timers, joins } = world();
    await joins('a', SMALL, { over: { request: asking(1) } });
    await timers.advance(0);
    await joins('b', SMALL);
    await timers.advance(0);
    assert.deepEqual(parseTurns(await disk.read(TURNS)).open.map(({ ticket }) => ticket), ['a']);
  });

  it('has no outcome while it waits', async () => {
    const { disk, timers, joins } = world();
    await disk.write(LOCK, stored(lock('merge')));
    const step = await joins('a', SMALL);
    await timers.advance(0);
    assert.deepEqual(step.causes(), ['held']);
    assert.throws(() => step.step.outcome(), /still waits in line/);
  });

  it('waits behind a step that came first, and takes its turn once that one left', async () => {
    const { timers, joins, goes, waitsBefore } = world();
    const first = await waitsBefore('first');
    const step = await joins('a', SMALL);
    await timers.advance(0);
    assert.deepEqual(step.causes(), ['queued']);
    await goes(first);
    await timers.advance(HEARD_MS);
    takenBy(step);
  });

  it('waits at its session cap, naming the session heavy steps alone', async () => {
    const { disk, timers, joins } = world();
    for (const [id, over] of [['h1', { heavy: true }], ['h2', { heavy: true }], ['s1', {}]] as const) {
      await disk.write(sharePath(id), stored(share(id, { session: 'po', ...over })));
    }
    const step = await joins('a', HEAVY);
    await timers.advance(0);
    const [told] = step.told;
    assert.ok(told?.kind === 'sessionCap');
    assert.equal(told.cap, 2);
    assert.deepEqual(told.running.map(({ id }) => id).sort(), ['h1', 'h2']);
  });

  it('keeps its place over the queue cutoff, its wait not running out', async () => {
    const { timers, joins } = world({ start: '2030-01-08T23:50:00.000Z' });
    const step = await joins('a', { ...SMALL, cutoffUtc: '23:30' }, { maxWaitMs: MINUTE_MS });
    await timers.advance(9 * MINUTE_MS);
    assert.deepEqual([step.ending().kind, step.causes()], ['waits', ['cutoff']]);
    await timers.advance(MINUTE_MS + HEARD_MS);
    takenBy(step);
  });

  it('waits for another admission, and goes on as soon as it ends', async () => {
    const { clock, disk, timers, joins, goes } = world();
    await disk.write(ADMIT, JSON.stringify({ ticket: 'x', pid: OTHER_PID, expiresAt: new Date(clock.now() + ADMIT_TTL_MS).toISOString() }));
    const step = await joins('a', SMALL);
    await timers.advance(HEARD_MS);
    assert.deepEqual([step.ending().kind, step.causes()], ['waits', ['admitting']]);
    await goes(ADMIT);
    await timers.advance(HEARD_MS);
    takenBy(step);
  });

  it('takes no turn without the admit file when the line got class turns since it was judged', async () => {
    const { disk, timers, memory, admission, joins } = world({ rules: SERIAL, memoryGate: true });
    memory.beforeCommit = async () => admission.set(PIPELINE);
    const step = await joins('a', SMALL, { over: { request: asking(1) } });
    await timers.advance(READING_MS);
    assert.equal(step.ending().kind, 'waits');
    assert.equal(await disk.read(sharePath('a')), undefined);
    await timers.advance(RETRY_MS);
    takenBy(step);
    assert.deepEqual(parseTurns(await disk.read(TURNS)).open.map(({ ticket }) => ticket), ['a']);
  });

  it('removes a lock file that is no lock once it stood long enough', async () => {
    for (const ask of [SMALL, WHOLE]) {
      const { disk, timers, joins } = world();
      await disk.write(LOCK, 'no lock');
      const step = await joins('a', ask);
      await timers.advance(0);
      assert.deepEqual(step.causes(), ['unknown']);
      await timers.advance(UNREADABLE_GRACE_MS + HEARD_MS);
      takenBy(step);
      assert.notEqual(await disk.read(LOCK), 'no lock');
    }
  });

  it('takes a share back for the process of its step, with the time it was away', async () => {
    const { clock, timers, joins } = world();
    const step = await joins('a', { ...SMALL, back: { id: 'a', pid: 7, awayMs: 1_000, awayAt: clock.now() - 5_000 } });
    await timers.advance(0);
    const { lock: held } = takenBy(step);
    assert.deepEqual([held.pid, held.awayMs], [7, 6_000]);
  });
});

describe('LineStep: the whole host (T8438)', () => {
  /** A step that holds the lock and waits for the share `s1` to end. */
  async function draining(options: JoinOptions = {}) {
    const made = world();
    await made.disk.write(sharePath('s1'), stored(share('s1')));
    const step = await made.joins('a', WHOLE, options);
    await made.timers.advance(0);
    assert.deepEqual([step.ending().kind, step.causes()], ['waits', ['draining']]);
    assert.equal(parseLock((await made.disk.read(LOCK)) ?? '')?.id, 'a', 'it keeps later steps out meanwhile');
    return { ...made, step };
  }

  it('holds the lock while the steps sharing the host end, then runs with its whole time', async () => {
    const { clock, timers, holds, goes, step } = await draining();
    await timers.advance(5 * MINUTE_MS);
    await goes(sharePath('s1'));
    await timers.advance(HEARD_MS);
    const { lock: held, sharing } = takenBy(step);
    assert.equal(sharing, undefined);
    assert.deepEqual([holds.renewed, holds.dropped], [['a'], []]);
    assert.ok(Date.parse(held.expiresAt) > clock.now() + TTL_MS - MINUTE_MS);
    assert.equal(await step.ticket(), undefined);
  });

  it('gives the lock up when it is withdrawn, stopped or out of time', async () => {
    const withdrawn = await draining();
    await withdrawn.step.withdraw();
    await withdrawn.timers.advance(HEARD_MS);
    assert.deepEqual(withdrawn.step.ending(), { kind: 'ended' });
    assert.deepEqual(withdrawn.step.step.outcome(), { kind: 'withdrawn' });

    const stop = new AbortController();
    const stopped = await draining({ stop: stop.signal });
    stop.abort(new Error('enough'));
    await stopped.timers.advance(HEARD_MS);
    assert.equal(stopped.step.ending().kind, 'failed');
    assert.equal(await stopped.step.ticket(), undefined);

    const late = await draining();
    await late.timers.advance(10 * MINUTE_MS);
    assert.equal(refusalOf(late.step).kind, 'draining');

    for (const { disk, holds } of [withdrawn, stopped, late]) {
      assert.deepEqual(holds.dropped, ['a']);
      assert.equal(await disk.read(LOCK), undefined);
    }
  });

  it('waits no longer than its lock lasts', async () => {
    const { timers, disk, step } = await draining({ maxWaitMs: 60 * MINUTE_MS });
    await timers.advance(TTL_MS);
    assert.equal(refusalOf(step).kind, 'draining');
    assert.equal(await disk.read(LOCK), undefined);
  });
});

describe('LineStep: a wait that ends without a turn (T8438)', () => {
  it('is withdrawn while it waits, holding nothing', async () => {
    const { disk, timers, holds, joins } = world();
    await disk.write(LOCK, stored(lock('merge')));
    const step = await joins('a', SMALL);
    await timers.advance(0);
    await step.withdraw();
    await timers.advance(HEARD_MS);
    assert.deepEqual(step.step.outcome(), { kind: 'withdrawn' });
    assert.deepEqual(holds.dropped, []);
  });

  it('gives up what it just took when a withdraw came first', async () => {
    const { disk, timers, holds, joins } = world({ rules: SERIAL });
    const step = await joins('a', WHOLE);
    holds.onHold = async () => void (await disk.remove(step.path));
    await timers.advance(0);
    assert.deepEqual(step.step.outcome(), { kind: 'withdrawn' });
    assert.deepEqual(holds.dropped, ['a']);
    assert.equal(await disk.read(LOCK), undefined);
  });

  it('gives up what it just took when a file then fails for good', async () => {
    const { disk, files, timers, holds, joins } = world();
    files.fail('write', TURNS, systemError('EISDIR'));
    const step = await joins('a', SMALL, { over: { request: asking(1) } });
    await timers.advance(0);
    const ending = step.ending();
    assert.ok(ending.kind === 'failed');
    assert.match(String(ending.error), /EISDIR/);
    assert.deepEqual(holds.dropped, ['a']);
    assert.equal(await disk.read(sharePath('a')), undefined);
    assert.equal(await step.ticket(), undefined);
    assert.equal(await disk.read(ADMIT), undefined, 'the admit file is free again');
  });

  it('waits on over a file refused for a moment, and fails with it once out of time', async () => {
    const mended = world();
    mended.files.fail('write', sharePath('a'), systemError('EBUSY'));
    const step = await mended.joins('a', SMALL);
    await mended.timers.advance(0);
    assert.equal(step.ending().kind, 'waits');
    mended.files.mend('write', sharePath('a'));
    await mended.timers.advance(RETRY_MS);
    takenBy(step);

    const refused = world();
    refused.files.fail('write', sharePath('a'), systemError('EBUSY'));
    const late = await refused.joins('a', SMALL, { maxWaitMs: MINUTE_MS });
    await refused.timers.advance(MINUTE_MS);
    assert.equal(late.ending().kind, 'failed');
  });

  it('gets one true look when it may not wait', async () => {
    const room = world({ memoryGate: true });
    const taker = await room.joins('a', SMALL, { maxWaitMs: 0 });
    await room.timers.advance(READING_MS);
    takenBy(taker);

    const short = world({ memoryGate: true });
    short.memory.free = 1_050;
    const refused = await short.joins('a', SMALL, { maxWaitMs: 0 });
    await short.timers.advance(READING_MS);
    assert.equal(refusalOf(refused).kind, 'memory');

    const held = world({ memoryGate: true });
    await held.disk.write(LOCK, stored(lock('merge')));
    const behind = await held.joins('a', SMALL, { maxWaitMs: 0 });
    await held.timers.advance(0);
    assert.equal(refusalOf(behind).kind, 'held');
  });

  it('runs out on time, but not while a step runs for one that outlasts the running', async () => {
    const { disk, timers, joins, goes } = world();
    await disk.write(LOCK, stored(lock('merge')));
    const patient = await joins('a', { ...SMALL, outlastRunning: true });
    const other = await joins('b', SMALL);
    await timers.advance(10 * MINUTE_MS);
    assert.equal(refusalOf(other).kind, 'held');
    assert.equal(await other.ticket(), undefined);
    await timers.advance(20 * MINUTE_MS);
    assert.equal(patient.ending().kind, 'waits');
    await goes(LOCK);
    await timers.advance(HEARD_MS);
    takenBy(patient);
  });
});

describe('LineStep: the gates on the host (T8438)', () => {
  it('waits on free memory, and reads the commit charge once, for the turn alone', async () => {
    const { timers, memory, joins } = world({ memoryGate: true });
    memory.free = 1_050;
    const step = await joins('a', SMALL);
    await timers.advance(READING_MS);
    assert.deepEqual(step.causes(), ['memory']);
    memory.free = 8_000;
    await timers.advance(READING_EVERY_MS);
    assert.equal(takenBy(step).sharing?.freeMb, 8_000);
    assert.equal(memory.commitReads, 1);
  });

  it('waits on a full host with the commit charge unread, and reads it once there is room', async () => {
    const { timers, memory, host, joins } = world({ memoryGate: true, busyPct: 100 });
    const step = await joins('a', SMALL);
    await timers.advance(READING_MS);
    assert.deepEqual(step.causes(), ['full']);
    await timers.advance(MINUTE_MS);
    assert.deepEqual([step.ending().kind, step.causes(), memory.commitReads], ['waits', ['full'], 0]);
    host.busy(0);
    await timers.advance(MINUTE_MS);
    takenBy(step);
    assert.equal(memory.commitReads, 1);
  });

  it('reads the commit charge again after thirty seconds or once a step ended, no sooner', async () => {
    const { disk, timers, memory, joins, goes } = world({ memoryGate: true });
    await disk.write(sharePath('s1'), stored(share('s1')));
    memory.lists([], { usedMb: 31_000, limitMb: 32_000 });
    const step = await joins('a', SMALL);
    await timers.advance(READING_MS);
    assert.deepEqual([step.causes(), memory.commitReads], [['commit'], 1]);
    await timers.advance(CHARGE_HOLDS_MS - 1_000);
    assert.equal(memory.commitReads, 1);
    await timers.advance(1_000 + READING_MS);
    assert.equal(memory.commitReads, 2);
    await goes(sharePath('s1'));
    memory.lists([], { usedMb: 10_000, limitMb: 32_000 });
    await timers.advance(READING_EVERY_MS);
    takenBy(step);
    assert.equal(memory.commitReads, 3);
  });

  it('starts on the reading it was judged by, however slow the commit charge is', async () => {
    const { timers, memory, joins } = world({ memoryGate: true });
    const slowMs = READING_EVERY_MS + 3_000;
    memory.beforeCommit = () => timers.sleep(slowMs);
    const step = await joins('a', SMALL);
    await timers.advance(READING_MS + slowMs);
    takenBy(step);
    assert.equal(memory.commitReads, 1);
  });

  it('lets a second heavy step in on a reading that began after the command of the first did', async () => {
    const { timers, readings, joins } = world({ cpuGate: true });
    const first = await joins('a', HEAVY);
    const second = await joins('b', HEAVY);
    await timers.advance(READING_MS);
    takenBy(first);
    await timers.advance(MINUTE_MS);
    assert.equal(second.ending().kind, 'waits', 'the command of the first has not begun');
    readings.began('a');
    await timers.advance(READING_EVERY_MS + READING_MS);
    takenBy(second);
  });
});

describe('LineStep: a heavy step whose wait ends before a reading may judge it (T8438)', () => {
  /** A world where a heavy step of this process just started, on a host `idlePct` idle. */
  const besideHeavy = async (idlePct: number) => {
    const at = world({ cpuGate: true });
    at.cpu.idlePct = idlePct;
    const first = await at.joins('a', HEAVY, { maxWaitMs: 0 });
    await at.timers.advance(READING_MS);
    takenBy(first);
    return at;
  };

  it('is judged by the next reading that shows the step beside it, its refusal naming the cause', async () => {
    for (const [idlePct, end] of [[30, 'cpu'], [60, 'taken']] as const) {
      const { timers, readings, joins } = await besideHeavy(idlePct);
      readings.began('a');
      const second = await joins('b', HEAVY, { maxWaitMs: 0 });
      await timers.advance(0);
      assert.equal(second.ending().kind, 'waits', 'the reading there is began before the first step did');
      await timers.advance(READING_EVERY_MS);
      assert.equal(end === 'taken' ? takenBy(second).kind : refusalOf(second).kind, end);
    }
  });

  it('is judged beside a step another process just started', async () => {
    const { clock, disk, timers, cpu, joins } = world({ cpuGate: true });
    cpu.idlePct = 30;
    await disk.write(sharePath('s1'), stored(share('s1', { heavy: true, acquiredAt: new Date(clock.now()).toISOString() })));
    const step = await joins('b', HEAVY, { maxWaitMs: 0 });
    await timers.advance(READING_MS);
    assert.equal(step.ending().kind, 'waits', 'the first reading began with the share');
    await timers.advance(READING_EVERY_MS);
    assert.equal(refusalOf(step).kind, 'cpu');
  });

  it('gives up while its ticket still lasts when the command beside it never begins', async () => {
    assert.ok(LAST_READING_MS < TICKET_GRACE_MS);
    const { timers, joins } = await besideHeavy(60);
    const second = await joins('b', HEAVY, { maxWaitMs: 0 });
    await timers.advance(LAST_READING_MS - 1);
    assert.equal(second.ending().kind, 'waits');
    await timers.advance(1);
    assert.equal(refusalOf(second).kind, 'admitting');
    assert.equal(await second.ticket(), undefined);
  });
});

describe('LineStep: its ticket (T8438)', () => {
  it('is due at half its wait only when it may start again then, or its ticket must say a later end', async () => {
    const { clock, timers, joins, goes, waitsBefore } = world();
    const first = await waitsBefore('first');
    await waitsBefore('next');
    const start = clock.now();
    const step = await joins('a', SMALL);
    const patient = await joins('b', { ...SMALL, outlastRunning: true });
    await timers.advance(0);
    assert.deepEqual([step.step.dueAt(), patient.step.dueAt()], [start + 10 * MINUTE_MS, start + 5 * MINUTE_MS]);
    await timers.advance(MINUTE_MS);
    await goes(first);
    await timers.advance(HEARD_MS);
    assert.equal(step.step.dueAt(), start + 5 * MINUTE_MS);
  });

  it('says a new cause at once, and a later end of its wait only once half of the one it says is gone', async () => {
    const { timers, joins, goes, waitsBefore } = world();
    const first = await waitsBefore('first');
    await waitsBefore('next');
    const step = await joins('a', SMALL);
    await timers.advance(0);
    const told = await step.ticket();
    assert.ok(told?.waitingOn !== undefined);
    await timers.advance(MINUTE_MS);
    await goes(first);
    await timers.advance(HEARD_MS);
    assert.notEqual(ticketExpiry(step.patience.deadline), told.expiresAt, 'the line moved, so its wait ends later');
    assert.equal((await step.ticket())?.expiresAt, told.expiresAt);
    await timers.advance(4 * MINUTE_MS);
    assert.equal((await step.ticket())?.expiresAt, ticketExpiry(step.patience.deadline));
    assert.deepEqual(step.causes(), ['queued']);
  });

  it('moves in line with its task, keeping what the step said of itself', async () => {
    const requests = new ScriptedRequests(({ kind, task }) => ({ kind, class: 'Improvements', classPct: 50, priority: 0, ...(task === undefined ? {} : { task }) }));
    const { timers, joins, waitsBefore } = world({ requests });
    await waitsBefore('first', { request: asking(1) });
    const own: TicketRequest = { ...asking(3), maxRunMinutes: 10, run: 'r1', repo: 'a/one' };
    const step = await joins('a', SMALL, { over: { request: own } });
    await timers.advance(MINUTE_MS - 1);
    assert.deepEqual([step.ending().kind, requests.reads], ['waits', 0]);
    await timers.advance(30_000 + HEARD_MS);
    const { lock: held } = takenBy(step);
    assert.ok('request' in held);
    assert.deepEqual(held.request, { ...own, priority: 0 });
    assert.equal(requests.reads, 1);
  });

  it('keeps its request when the task cannot be read for a moment, and fails on any other error', async () => {
    for (const [code, kind] of [['EBUSY', 'waits'], ['EISDIR', 'failed']] as const) {
      const requests = new ScriptedRequests((request) => ({ ...asking(1), kind: request.kind }), new Map([[1, systemError(code)]]));
      const { disk, timers, joins } = world({ requests });
      await disk.write(LOCK, stored(lock('merge')));
      const step = await joins('a', SMALL, { over: { request: asking(1) } });
      await timers.advance(2 * MINUTE_MS - 1);
      assert.deepEqual([step.ending().kind, requests.reads], [kind, 1], code);
    }
  });
});
