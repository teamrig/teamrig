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
import { MemoryFiles, normalisePath } from '../testing/memory-files.ts';
import { ScriptedRequests } from '../testing/scripted-requests.ts';
import { WatchedFiles } from '../testing/watched-files.ts';
import type { Files } from '../core/files.ts';
import type { AdmissionRules } from './admission.ts';
import { ADMIT_TTL_MS, AdmitFile } from './admit-file.ts';
import { endedText, EMPTY_TURNS, parseTurns, turnsText } from './class-turns.ts';
import { CpuGate } from './cpu.ts';
import { CpuCeiling, heavyStart, MAX_WINDOW_MS } from './cpu-ceiling.ts';
import { HeldWakes } from './held-wakes.ts';
import { HostLine, UNREADABLE_GRACE_MS } from './host-line.ts';
import { WaitReports, type AwayShare, type HostLockInfo, type HostShare, type LockWait, type LockWaiter, type Look, type StepAsk, type Taking, type TicketRequest } from './host-lock.ts';
import { CHARGE_HOLDS_MS, HostReadings, READING_EVERY_MS, SHARE_START_MS } from './host-readings.ts';
import { TICKET_GRACE_MS, ticketExpiry } from './line-order.ts';
import { PID_CHECK_MS, WHOLE_LOOK_MS } from './line-keeper.ts';
import { LAST_READING_MS, LineStep, RETRY_MS, type StepHolder, type StepHolds } from './line-step.ts';
import { parseLock, parseShare, parseWaiter, stored } from './lock-records.ts';
import { MemoryGate } from './memory-gate.ts';
import { Patience } from './patience.ts';
import type { RequestSource } from './process-request.ts';

const LOCK = join('state', 'host.lock');
const QUEUE = `${LOCK}.queue`;
const SHARED = `${LOCK}.shared`;
const TURNS = `${LOCK}.turns.json`;
const ENDED = `${LOCK}.ended`;
const AWAY = `${LOCK}.away`;
const ADMIT = `${LOCK}.admit`;
const CPU_SAMPLES = `${LOCK}.cpu-samples`;
const CPU_STARTS = `${LOCK}.cpu-starts`;
const HELD_WAKES = `${LOCK}.held-wakes`;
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
const LIGHT: StepAsk = { light: true };

const ticketName = (id: string, arrivedAt: string, light: boolean = false): string => `${String(Date.parse(arrivedAt)).padStart(15, '0')}-${id}.${light ? 'light' : 'json'}`;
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

/** What the processes of one host share: its clock and timers, its files, and its cores. */
interface SharedHost {
  readonly clock: FakeClock;
  readonly disk: MemoryFiles;
  readonly signals: FakeFolderSignals;
  readonly timers: FakeTimers;
  readonly host: FakeCpuCounters;
}

function newHost(start: string, busyPct: number | undefined): SharedHost {
  const clock = new FakeClock(start);
  return { clock, disk: new MemoryFiles({}, clock), signals: new FakeFolderSignals(), timers: new FakeTimers(clock), host: new FakeCpuCounters(clock, busyPct) };
}

interface WorldOptions {
  readonly rules?: AdmissionRules;
  readonly start?: string;
  readonly memoryGate?: boolean;
  readonly cpuGate?: boolean;
  /** With it every start passes a CPU ceiling of 95% over a host that busy, its `host` the spec's to change. */
  readonly busyPct?: number | undefined;
  /** The host of another world, which this one is a second process on, under the same ceiling. */
  readonly beside?: SharedHost;
  readonly requests?: RequestSource;
}

interface JoinOptions {
  readonly maxWaitMs?: number;
  readonly stop?: AbortSignal;
  readonly over?: Partial<LockWaiter>;
}

/** How a step's keeping stands. */
type Ending = { readonly kind: 'waits' } | { readonly kind: 'ended' } | { readonly kind: 'failed'; readonly error: unknown };

function world({ rules = PIPELINE, start = START, memoryGate = false, cpuGate = false, busyPct, beside, requests }: WorldOptions = {}) {
  const { clock, disk, signals, timers, host } = beside ?? newHost(start, busyPct);
  const watched = new WatchedFiles(disk);
  const files = new FaultyFiles(watched);
  const memory = new HookedMemory();
  const cpu = new FakeHostCpu();
  const admission = new SettableAdmission(rules);
  const alive = (): boolean => true;
  const ceiling = busyPct === undefined && beside === undefined ? undefined : new CpuCeiling(LOCK, 95, { cpu: host, files, clock, sleep: timers.sleep });
  const readings = new HostReadings({ memory, cpu, clock, sleep: timers.sleep, ceiling });
  const troubles: string[] = [];
  const line = new HostLine(LOCK, { files, clock, alive, signals, timers, readings, ceiling, admission, loading: noLoadingTabs, tell: (text) => void troubles.push(text) });
  const admit = new AdmitFile(ADMIT, { files, clock, pid: 1, alive });
  const heldWakes = ceiling === undefined ? undefined : new HeldWakes(LOCK, { files, clock, ceiling, admit, newId: () => 'unused' });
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
    heldWakes,
    requests,
  };

  /** Puts a step of this process in the line and has the line keep it. */
  const joins = async (id: string, ask: StepAsk, { maxWaitMs = 10 * MINUTE_MS, stop, over = {} }: JoinOptions = {}) => {
    const patience = new Patience(clock.now(), maxWaitMs);
    const light = ask.light === true;
    const waiter: LockWaiter = { id, pid: 1, session: 'po', purpose: 'test', arrivedAt: '2030-01-08T09:00:00.000Z', expiresAt: ticketExpiry(patience.deadline), ...(light ? { light } : {}), ...over };
    const name = ticketName(id, waiter.arrivedAt, light);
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
    const path = join(QUEUE, ticketName(id, arrivedAt, over.light));
    await disk.write(path, stored({ id, pid: OTHER_PID, session: 'other', purpose: 'test', arrivedAt, expiresAt: LATER, ...over }));
    return path;
  };
  return { clock, disk, files, watched, signals, timers, memory, cpu, host, admission, readings, line, holds, troubles, joins, goes, waitsBefore };
}

/** Another process on the host: the starts it lists, and the wakes it holds for the CPU. */
function otherProcess({ clock, disk, host }: SharedHost) {
  const ceiling = new CpuCeiling(LOCK, 95, { cpu: host, files: disk, clock, sleep: clock.sleep });
  const admit = new AdmitFile(ADMIT, { files: disk, clock, pid: OTHER_PID, alive: () => true });
  const wakes = new HeldWakes(LOCK, { files: disk, clock, ceiling, admit, newId: () => 'h1' });
  /** It starts a heavy step of `workers` processes. */
  const starts = (workers: number): Promise<void> => ceiling.note(heavyStart(workers));
  /** It holds a wake of `session` on the full host; whether that wake is released. */
  const holdsWake = async (session: string, urgency: number): Promise<() => Promise<boolean>> => {
    const wake = { team: 'app', session };
    assert.equal(await wakes.start(wake, urgency), 'held');
    return async () => (await disk.read(wakes.releaseFileOf(wake))) !== undefined;
  };
  return { starts, holdsWake };
}

/** The host is `pct` busy from now on, and every sample of before is too old to count. */
async function settles({ host, timers }: SharedHost, pct: number): Promise<void> {
  host.busy(pct);
  await timers.advance(MAX_WINDOW_MS + 1);
}

/** One process took its turn, and the signals tell the other: a ticket left, a share or the lock came, the admit file went. */
async function turnIsTold({ signals, timers }: SharedHost): Promise<void> {
  signals.change(QUEUE);
  signals.change(SHARED);
  signals.change(dirname(ADMIT));
  await timers.advance(HEARD_MS);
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

  it('waits and starts past an ended marker that cannot be read, whose charge is corrected once it can be', async () => {
    const { disk, files, timers, troubles, joins, goes } = world();
    const small: StepAsk = { need: { shares: true, reserveMb: 100, expectedMinutes: 1 } };
    const marker = join(ENDED, 'gone.json');
    const open = [{ ticket: 'gone', class: 'Improvements', pct: 50, at: '2030-01-08T09:40:00.000Z', minutes: 10 }];
    await disk.write(TURNS, turnsText({ ...EMPTY_TURNS, classes: new Map([['Improvements', 20]]), open }));
    await disk.write(marker, endedText('2030-01-08T09:45:00.000Z'));
    await disk.write(LOCK, stored(lock('held')));
    files.fail('read', marker, systemError('EBUSY', 'a message with the content'));
    const first = await joins('a', small, { over: { request: asking(1) } });
    await timers.advance(10 * WHOLE_LOOK_MS);
    assert.deepEqual([first.ending().kind, troubles], ['waits', [`${marker} could not be read (EBUSY)`]]);

    await goes(LOCK);
    await timers.advance(HEARD_MS);
    takenBy(first);
    const uncorrected = parseTurns(await disk.read(TURNS));
    assert.deepEqual([uncorrected.open.map(({ ticket }) => ticket), uncorrected.classes.get('Improvements')], [['gone', 'a'], 22]);
    assert.ok((await disk.read(marker)) !== undefined, 'the end stays marked until it is counted');

    files.mend('read', marker);
    const second = await joins('b', small, { over: { request: asking(1) } });
    await timers.advance(0);
    takenBy(second);
    const corrected = parseTurns(await disk.read(TURNS));
    // It ran 5 minutes of the 10 charged, at half the host: 10 less, beside the 2 of the second step.
    assert.deepEqual([corrected.open.map(({ ticket }) => ticket), corrected.classes.get('Improvements')], [['a', 'b'], 14]);
    assert.equal(await disk.read(marker), undefined);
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

  it('gives the lock up once it ran out though the line cannot be listed', async () => {
    const { timers, disk, files, step } = await draining({ maxWaitMs: 60 * MINUTE_MS });
    files.fail('list', QUEUE, systemError('EBUSY'));
    await timers.advance(TTL_MS - MINUTE_MS);
    assert.equal(step.ending().kind, 'waits');
    assert.equal(parseLock((await disk.read(LOCK)) ?? '')?.id, 'a', 'refused looks alone do not cost it the lock');
    await timers.advance(MINUTE_MS + PID_CHECK_MS);
    assert.equal(step.ending().kind, 'failed');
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

  it('fails once its own time is over while the line cannot be listed, and leaves it, one with more time waiting on', async () => {
    const { disk, files, timers, joins } = world();
    await disk.write(LOCK, stored(lock('held')));
    const late = await joins('a', SMALL, { maxWaitMs: MINUTE_MS });
    const other = await joins('b', SMALL);
    await timers.advance(0);
    files.fail('list', QUEUE, systemError('EBUSY'));
    await timers.advance(MINUTE_MS - 1);
    assert.deepEqual([late.ending().kind, other.ending().kind], ['waits', 'waits']);
    await timers.advance(PID_CHECK_MS);
    assert.deepEqual([late.ending().kind, await late.ticket()], ['failed', undefined]);
    await timers.advance(3 * WHOLE_LOOK_MS);
    assert.equal(other.ending().kind, 'waits');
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

  it('never lets a step of each lane start on memory with room for one, though two processes judge them at once', async () => {
    const one = world({ memoryGate: true });
    const two = world({ memoryGate: true, beside: one });
    for (const { memory } of [one, two]) {
      memory.free = 1_550;
    }
    const writing = one.files.hold('write', sharePath('a'));
    const heavy = await one.joins('a', HEAVY, { over: { request: { ...asking(2), heavy: true } } });
    const small = await two.joins('b', SMALL, { over: { request: asking(2) } });
    await one.timers.advance(READING_MS);
    await writing.reached;
    assert.deepEqual([small.ending().kind, small.causes()], ['waits', ['admitting']], 'the first has its room, its share not written yet');
    writing.resume();
    await one.timers.advance(0);
    await turnIsTold(one);
    takenBy(heavy);
    assert.deepEqual([small.ending().kind, small.causes()], ['waits', ['admitting', 'memory']]);
    await two.goes(sharePath('a'));
    await one.timers.advance(READING_EVERY_MS);
    takenBy(small);
  });

  it('counts the memory of a share that came since the look that gave it its turn, told by no signal', async () => {
    const { disk, timers, memory, joins } = world({ memoryGate: true });
    memory.free = 1_550;
    memory.beforeCommit = () => disk.write(sharePath('s1'), stored(share('s1', { reserveMb: 500 })));
    const step = await joins('a', SMALL);
    await timers.advance(READING_MS);
    assert.deepEqual([step.ending().kind, step.causes()], ['waits', ['memory']]);
    assert.equal(await disk.read(sharePath('a')), undefined);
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

describe('LineStep: under the CPU ceiling (T8438)', () => {
  /** A start shows in the first reading ten seconds after a sample that was taken after it. */
  const SHOWN_MS = 30_000;

  it('holds ten steps of every lane on a full host by one reading each five seconds, with no process, admission or end of a wait', async () => {
    const { timers, memory, cpu, watched, joins } = world({ memoryGate: true, cpuGate: true, busyPct: 100 });
    const steps: Joined[] = [];
    for (const [ask, heavy, ids] of [[SMALL, false, ['s1', 's2', 's3', 's4']], [HEAVY, true, ['h1', 'h2', 'h3']], [LIGHT, false, ['l1', 'l2', 'l3']]] as const) {
      for (const id of ids) {
        steps.push(await joins(id, ask, { maxWaitMs: 4 * MINUTE_MS, over: { request: { ...asking(2), heavy } } }));
      }
    }
    await timers.advance(10 * MINUTE_MS - 1);
    assert.deepEqual(new Set(steps.map(({ ending }) => ending().kind)), new Set(['waits']));
    assert.deepEqual([cpu.reads / 2, memory.commitReads], [120, 0]);
    const countOf = (paths: readonly string[], path: string): number => paths.filter((one) => one === normalisePath(path)).length;
    assert.equal(countOf(watched.written(), ADMIT), 0);
    assert.ok(countOf(watched.opened(), CPU_SAMPLES) <= 120, 'the samples are read once a reading');
    assert.ok(countOf(watched.written(), CPU_SAMPLES) <= 60, 'and written each ten seconds at most');
    assert.equal(countOf(watched.opened(), CPU_STARTS), countOf(watched.opened(), TURNS), 'the starts are read once a look, as the turns are');
    assert.deepEqual(watched.touched().filter((path) => path.startsWith(normalisePath(HELD_WAKES))), [], 'no wake could go, so none is looked for');
  });

  it('keeps a heavy step on an idle host under the ceiling, also one that takes its share back, and no small or light one (T8427)', async () => {
    const back: StepAsk = { back: { id: 'a', pid: OTHER_PID, awayMs: 0 } };
    for (const [ask, fit] of [[HEAVY, { workers: 7, stretch: 1 }], [WHOLE, { workers: 7, stretch: 1 }], [back, { workers: 7, stretch: 1 }], [SMALL, undefined], [LIGHT, undefined]] as const) {
      const { timers, joins } = world({ busyPct: 0 });
      const step = await joins('a', ask);
      await timers.advance(READING_MS);
      assert.deepEqual(takenBy(step).fit, fit, JSON.stringify(ask));
    }
  });

  it('lets one heavy step of two processes in, and the other once a reading shows the first', async () => {
    const one = world({ busyPct: 0 });
    const two = world({ beside: one });
    const over = { request: { ...asking(2), heavy: true } };
    const steps = [await one.joins('a', HEAVY, { over }), await two.joins('b', HEAVY, { over })];
    await one.timers.advance(READING_MS);
    await turnIsTold(one);
    const held = steps.filter(({ ending }) => ending().kind === 'waits');
    const [late] = held;
    assert.ok(late !== undefined && held.length === 1, 'one went, one waits');
    await one.timers.advance(SHARE_START_MS + READING_EVERY_MS + READING_MS);
    assert.deepEqual([late.ending().kind, late.causes().at(-1)], ['waits', 'full']);
    await one.timers.advance(SHOWN_MS);
    takenBy(late);
  });

  it('reads the commit charge again only once a reading shows the start that took its room meanwhile', async () => {
    const at = world({ memoryGate: true, busyPct: 0 });
    const { timers, memory, joins } = at;
    const other = otherProcess(at);
    memory.beforeCommit = async () => {
      memory.beforeCommit = () => Promise.resolve();
      await other.starts(7);
    };
    const step = await joins('a', SMALL);
    await timers.advance(READING_MS);
    assert.deepEqual([step.ending().kind, step.causes(), memory.commitReads], ['waits', ['full'], 1]);
    await timers.advance(2 * READING_EVERY_MS);
    assert.deepEqual([step.ending().kind, step.causes(), memory.commitReads], ['waits', ['full'], 1]);
    await timers.advance(SHOWN_MS);
    takenBy(step);
    assert.equal(memory.commitReads, 2);
  });

  it('starts a light step beside a held host, behind light steps alone', async () => {
    const { disk, timers, joins, goes, waitsBefore } = world({ busyPct: 0 });
    await disk.write(LOCK, stored(lock('merge')));
    await waitsBefore('small', { request: asking(0) });
    await waitsBefore('heavy', { request: { ...asking(0), heavy: true } });
    const first = await waitsBefore('light', { light: true, request: asking(2) });
    const step = await joins('a', LIGHT, { over: { request: asking(2) } });
    await timers.advance(READING_MS);
    const [told] = step.told;
    assert.ok(told?.kind === 'queued' && step.told.length === 1);
    assert.equal(told.first.id, 'light');
    await goes(first);
    await timers.advance(HEARD_MS + READING_MS);
    assert.equal(takenBy(step).away, true);
    assert.equal(parseLock((await disk.read(LOCK)) ?? '')?.id, 'merge');
    assert.notEqual(await disk.read(awayPath('a')), undefined);
  });

  it('leaves no away record of a light step withdrawn as it starts', async () => {
    const { disk, timers, holds, joins } = world({ busyPct: 0 });
    const step = await joins('a', LIGHT);
    holds.onHold = async () => void (await disk.remove(step.path));
    await timers.advance(READING_MS);
    assert.deepEqual(step.ending(), { kind: 'ended' });
    assert.deepEqual(step.step.outcome(), { kind: 'withdrawn' });
    assert.deepEqual([holds.dropped, await disk.read(awayPath('a'))], [['a'], undefined]);
  });

  it('releases a more urgent held wake first, and waits when that took the room; a less urgent one stays held', async () => {
    for (const [urgency, released, end] of [[0, true, 'waits'], [3, false, 'ended']] as const) {
      const at = world({ busyPct: 100 });
      const isReleased = await otherProcess(at).holdsWake('alpha', urgency);
      await settles(at, 80);
      const step = await at.joins('a', SMALL, { over: { request: asking(2) } });
      await at.timers.advance(READING_MS);
      assert.deepEqual([await isReleased(), step.ending().kind, step.causes()], [released, end, released ? ['full'] : []]);
    }
  });

  it('releases a more urgent held wake while the step itself waits for a start to show', async () => {
    const at = world({ busyPct: 100 });
    const other = otherProcess(at);
    const isReleased = await other.holdsWake('alpha', 0);
    await settles(at, 0);
    await other.starts(1);
    const step = await at.joins('a', HEAVY, { over: { request: { ...asking(2), heavy: true } } });
    await at.timers.advance(READING_MS);
    assert.deepEqual([await isReleased(), step.ending().kind, step.causes()], [true, 'waits', ['full']]);
    assert.equal(await at.disk.read(ADMIT), undefined, 'the admit file is free again');
  });

  it('renews the lock of a step that waits for the CPU once the steps beside it ended, and runs it when there is room', async () => {
    const { clock, disk, timers, host, holds, goes, joins } = world({ busyPct: 100 });
    await disk.write(sharePath('s1'), stored(share('s1')));
    const step = await joins('a', WHOLE);
    await timers.advance(READING_MS);
    await goes(sharePath('s1'));
    for (let passedMs = 0; passedMs < 3 * TTL_MS; passedMs += MINUTE_MS) {
      await timers.advance(MINUTE_MS);
      const held = parseLock((await disk.read(LOCK)) ?? '');
      assert.ok(held?.id === 'a' && Date.parse(held.expiresAt) > clock.now(), 'its lock is live');
    }
    assert.deepEqual([step.ending().kind, step.causes()], ['waits', ['draining', 'full']]);
    assert.ok(holds.renewed.length >= 3);
    host.busy(0);
    await timers.advance(MINUTE_MS);
    assert.ok(Date.parse(takenBy(step).lock.expiresAt) > clock.now() + TTL_MS - MINUTE_MS);
    assert.deepEqual(holds.dropped, []);
  });

  it('never lets two steps of a serial line pass on one room', async () => {
    const one = world({ rules: SERIAL, busyPct: 80 });
    const two = world({ rules: SERIAL, beside: one });
    const listing = one.files.hold('write', CPU_STARTS);
    const first = await one.joins('a', HEAVY);
    await one.timers.advance(READING_MS);
    await listing.reached;
    const second = await two.joins('b', LIGHT);
    await one.timers.advance(READING_MS);
    assert.deepEqual([second.ending().kind, second.causes().at(-1)], ['waits', 'admitting'], 'the first has its room, not listed yet');
    listing.resume();
    await one.timers.advance(0);
    await turnIsTold(one);
    takenBy(first);
    assert.deepEqual([second.ending().kind, second.causes().at(-1)], ['waits', 'full']);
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
