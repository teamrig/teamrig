import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Sleep } from '../core/lock.ts';
import { TimeZone } from '../core/zone.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { FakeHostMemory, noLoadingTabs } from '../testing/fake-host-memory.ts';
import { gateReadings, linePorts } from '../testing/line-ports.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { refusalOf, takeWhenClear, type ClearancePhase, type ClearanceRequest, type Readiness } from './clearance.ts';
import { lineRequests } from '../testing/line-tickets.ts';
import { heldBy, OTHER, waiterAhead } from '../testing/held-lock.ts';
import { withdrawnLock } from '../testing/withdrawn-lock.ts';
import type { AdmissionRules } from './admission.ts';
import { fixedAdmission } from '../testing/fixed-admission.ts';
import { CpuCeiling } from './cpu-ceiling.ts';
import { CpuGate } from './cpu.ts';
import { HostLock, type HostLockInfo } from './host-lock.ts';
import { MemoryGate } from './memory-gate.ts';
import type { LineRequest } from './process-request.ts';
import type { WaitCause } from './wait-cause.ts';

const LOCK_PATH = '/kit/host.lock';
const ME = 4242;
const POLL_MS = 30_000;

/** Another step's lock, held until 12:20 by a process that runs. */
const OTHERS_LOCK = heldBy();

/** What the step's ticket says it asks: merge work for a Roadmap task at priority 1. */
const LINE: LineRequest = { kind: 'merge', task: 'T5', priority: 1, class: 'Roadmap', classPct: 60 };

interface World {
  readonly files: MemoryFiles;
  readonly clock: FakeClock;
  readonly lock: HostLock;
  /** The text of each reason to wait told, and its cause beside it in `causes`. */
  readonly waits: string[];
  readonly causes: WaitCause[];
  readonly request: ClearanceRequest;
  /** The request of each ticket in the host lock's line, read each time the lock sleeps between polls. */
  readonly asked: unknown[];
  /** The names of the tickets in the host lock's line, read each time the lock sleeps between polls. */
  readonly tickets: string[];
}

/**
 * A deploy step's lock over files in memory at 10:00, waiting at most `maxWaitMs`; with `memory`, the step passes a
 * memory gate over that host first (the config defaults; its read gaps take no time); with `admission`, the line is
 * ordered by those rules; with `busyPct`, the step passes the CPU ceiling of a host that busy (the config defaults).
 */
function world(initial: Readonly<Record<string, string>> = {}, maxWaitMs: number = 60 * 60_000, memory?: FakeHostMemory, admission?: AdmissionRules, busyPct?: number): World {
  const clock = new FakeClock('2030-01-08T10:00:00Z');
  const files = new MemoryFiles(initial, clock);
  const [asked, tickets]: [unknown[], string[]] = [[], []];
  const cpu = new FakeCpuCounters(clock, busyPct);
  const ceiling = busyPct === undefined ? undefined : new CpuCeiling(LOCK_PATH, 95, { cpu, files, clock, sleep: clock.sleep });
  const sleep: Sleep = async (ms) => {
    asked.push(...(await lineRequests(files, LOCK_PATH)));
    tickets.push(...(await files.list(`${LOCK_PATH}.queue`)));
    await clock.sleep(ms);
  };
  const lock = new HostLock(LOCK_PATH, 150 * 60_000, {
    files,
    clock,
    ...linePorts(clock, sleep),
    ...(memory === undefined && busyPct === undefined ? {} : { readings: gateReadings(clock, { memory, cpu, ceiling }) }),
    pid: ME,
    alive: (pid) => pid === ME || pid === OTHER,
    newId: () => 'mine',
    zone: TimeZone.UTC,
    ...(memory === undefined ? {} : { memory: new MemoryGate(memory, async () => undefined, { floorMb: 4096, heavyReserveMb: 4096, commitMaxPct: 92 }, noLoadingTabs) }),
    ...(admission === undefined ? {} : { admission: fixedAdmission(admission) }),
    ...(ceiling === undefined ? {} : { cpu: new CpuGate(cpu, clock.sleep, { heavyIdleCpuPct: 25, allCoreKinds: [] }), ceiling }),
  });
  const [waits, causes]: [string[], WaitCause[]] = [[], []];
  const onWait: ClearanceRequest['onWait'] = (told) => {
    waits.push(told.text);
    causes.push(told.cause);
  };
  return { files, clock, lock, waits, causes, asked, tickets, request: { session: 'api', purpose: 'merge api', line: LINE, maxWaitMs, pollMs: POLL_MS, onWait, zone: TimeZone.UTC } };
}

/** Answers the readiness checks in turn, the last one from then on. */
function answers(...replies: readonly Readiness[]): () => Promise<Readiness> {
  let asked = 0;
  return async () => {
    const reply = replies[Math.min(asked, replies.length - 1)];
    asked += 1;
    assert.ok(reply !== undefined);
    return reply;
  };
}

const GO: Readiness = { kind: 'go' };
const FROZEN: Readiness = { kind: 'wait', cause: 'freeze', reason: 'deploy freeze by po on cloud-api until 2030-01-08 10:02 UTC (p95)' };

describe('takeWhenClear', () => {
  it('takes the lock file, never a share, under pipeline admission: a merge or a deploy takes the whole host (T2210)', async () => {
    const pipeline: AdmissionRules = { mode: 'pipeline', agingMinutes: 15, memoryPassMinutes: 15, perSessionRunning: 2, maxHeavyParallel: 2, maxSmallParallel: 4, defaultClass: 'Improvements' };
    const { files, clock, lock, request } = world({}, 60 * 60_000, undefined, pipeline);
    const clearance = await takeWhenClear(answers(GO), { lock, clock, sleep: clock.sleep }, request);
    assert.deepEqual([clearance.kind, files.get(LOCK_PATH) === undefined, await files.list(`${LOCK_PATH}.shared`)], ['taken', false, []]);
  });

  it('takes the lock at once when nothing holds the step', async () => {
    const { files, clock, lock, waits, request } = world();
    const clearance = await takeWhenClear(answers(GO), { lock, clock, sleep: clock.sleep }, request);
    assert.equal(clearance.kind, 'taken');
    assert.match(files.get(LOCK_PATH) ?? '', /"purpose":"merge api"/);
    assert.deepEqual(waits, []);
  });

  it('hands on the idle CPU the lock was taken on (T7734)', async () => {
    const { clock, lock, request } = world({}, 60 * 60_000, undefined, undefined, 67);
    const clearance = await takeWhenClear(answers(GO), { lock, clock, sleep: clock.sleep }, request);
    assert.equal(clearance.kind === 'taken' ? clearance.startIdleCpuPct : clearance.kind, 33);
  });

  it('refuses at once, without the lock, on a cutoff or blackout', async () => {
    const { files, clock, lock, request } = world();
    const clearance = await takeWhenClear(answers({ kind: 'refuse', reason: 'queue cutoff after 22:30 UTC' }), { lock, clock, sleep: clock.sleep }, request);
    assert.deepEqual(clearance, { kind: 'refused', reason: 'queue cutoff after 22:30 UTC' });
    assert.equal(files.get(LOCK_PATH), undefined);
    assert.deepEqual(clock.sleeps, []);
  });

  it('waits out a freeze, logging its reason once as a freeze, then takes the lock', async () => {
    const { clock, lock, waits, causes, request } = world();
    const clearance = await takeWhenClear(answers(FROZEN, FROZEN, FROZEN, GO), { lock, clock, sleep: clock.sleep }, request);
    assert.equal(clearance.kind, 'taken');
    assert.deepEqual([waits, causes], [[FROZEN.reason], ['freeze']]);
    assert.deepEqual(clock.sleeps, [POLL_MS, POLL_MS, POLL_MS]);
  });

  it('gives up when a freeze outlasts the wait, sleeping no further than its end', async () => {
    const { files, clock, lock, request } = world({}, 45_000);
    const clearance = await takeWhenClear(answers(FROZEN), { lock, clock, sleep: clock.sleep }, request);
    assert.deepEqual(clearance, { kind: 'gaveUp', reason: FROZEN.reason });
    assert.deepEqual(clock.sleeps, [POLL_MS, 15_000]);
    assert.equal(files.get(LOCK_PATH), undefined);
  });

  it('waits on past the wait while the step holding the lock runs, its wait told as one on the lock, then takes it (T7777)', async () => {
    const { clock, lock, waits, causes, request } = world({ [LOCK_PATH]: heldBy('2030-01-08T10:03:00.000Z') }, 60_000);
    const clearance = await takeWhenClear(answers(GO), { lock, clock, sleep: clock.sleep }, request);
    assert.deepEqual([clearance.kind, causes, new Date(clock.now()).toISOString()], ['taken', ['lock'], '2030-01-08T10:03:00.000Z']);
    assert.match(waits[0] ?? '', /^the host lock: po/);
  });

  it('gives up when another step stays ahead in line past the wait and none runs, its wait told as one on the line', async () => {
    const { clock, lock, waits, causes, request } = world(Object.fromEntries([waiterAhead(LOCK_PATH)]), 60_000);
    const clearance = await takeWhenClear(answers(GO), { lock, clock, sleep: clock.sleep }, request);
    assert.equal(clearance.kind, 'gaveUp');
    assert.match(clearance.kind === 'gaveUp' ? clearance.reason : '', /^host lock still held by po/);
    assert.deepEqual(causes, ['line']);
    assert.match(waits[0] ?? '', /^the host lock: po/);
  });

  it('gives up naming the host memory when it stays short past the wait, holding no lock (T2192)', async () => {
    const { files, clock, lock, waits, causes, request } = world({}, 60_000, new FakeHostMemory(5000));
    const clearance = await takeWhenClear(answers(GO), { lock, clock, sleep: clock.sleep }, request);
    const short = 'host memory: 5000 MB free, 8192 MB needed (4096 kept free for the host + 4096 for this step)';
    assert.deepEqual([clearance, waits, causes, files.get(LOCK_PATH)], [{ kind: 'gaveUp', reason: `host memory still short: ${short}` }, [`the host lock: ${short}`], ['memory'], undefined]);
  });

  it("ends as withdrawn, holding no lock, when its place in the host lock's line was withdrawn", async () => {
    const { clock, request } = world();
    const released: HostLockInfo[] = [];
    const clearance = await takeWhenClear(answers(GO), { lock: withdrawnLock(released), clock, sleep: clock.sleep }, request);
    assert.deepEqual([clearance, released], [{ kind: 'withdrawn', reason: "withdrawn from the host lock's line (teamrig withdraw)" }, []]);
  });

  it('names the phase of each ask: before the lock, then under it', async () => {
    const { clock, lock, request } = world();
    const asked: ClearancePhase[] = [];
    const reply = answers(GO, FROZEN, GO, GO);
    const clearance = await takeWhenClear(
      async (phase) => {
        asked.push(phase);
        return reply();
      },
      { lock, clock, sleep: clock.sleep },
      request,
    );
    assert.equal(clearance.kind, 'taken');
    assert.deepEqual(asked, ['before', 'locked', 'before', 'locked']);
  });

  it('releases the lock and waits again when a freeze started while it waited for the lock', async () => {
    const { files, clock, lock, waits, request } = world();
    const clearance = await takeWhenClear(answers(GO, FROZEN, FROZEN, GO, GO), { lock, clock, sleep: clock.sleep }, request);
    assert.equal(clearance.kind, 'taken');
    assert.deepEqual(waits, [FROZEN.reason]);
    assert.deepEqual(clock.sleeps, [POLL_MS, POLL_MS]);
    assert.match(files.get(LOCK_PATH) ?? '', /"session":"api"/);
  });

  it('releases the lock and refuses when the cutoff passed while it waited for the lock', async () => {
    const { files, clock, lock, request } = world();
    const clearance = await takeWhenClear(answers(GO, { kind: 'refuse', reason: 'cutoff' }), { lock, clock, sleep: clock.sleep }, request);
    assert.deepEqual(clearance, { kind: 'refused', reason: 'cutoff' });
    assert.equal(files.get(LOCK_PATH), undefined);
  });

  it('releases the lock and gives up when a freeze found under the lock outlasts the wait', async () => {
    const { files, clock, lock, request } = world({}, 0);
    const clearance = await takeWhenClear(answers(GO, FROZEN), { lock, clock, sleep: clock.sleep }, request);
    assert.deepEqual(clearance, { kind: 'gaveUp', reason: FROZEN.reason });
    assert.equal(files.get(LOCK_PATH), undefined);
  });

  it("waits in the host lock's line with a ticket saying what the step asks: its line request, its memory need, whole host (T2210)", async () => {
    const held = world({ [LOCK_PATH]: OTHERS_LOCK }, 60_000);
    await takeWhenClear(answers(GO), { lock: held.lock, clock: held.clock, sleep: held.clock.sleep }, held.request);
    const short = world({}, 60_000, new FakeHostMemory(5000));
    await takeWhenClear(answers(GO), { lock: short.lock, clock: short.clock, sleep: short.clock.sleep }, short.request);
    assert.ok(held.asked.length > 0 && short.asked.length > 0);
    assert.deepEqual(
      [held.asked, short.asked],
      [held.asked.map(() => ({ ...LINE, needMb: 0, heavy: true, exclusive: true })), short.asked.map(() => ({ ...LINE, needMb: 4096, heavy: true, exclusive: true }))],
    );
  });

  it('names the detached run of a step on its ticket, beside what it asks (T7764)', async () => {
    const detached = world({ [LOCK_PATH]: OTHERS_LOCK }, 60_000);
    await takeWhenClear(answers(GO), { lock: detached.lock, clock: detached.clock, sleep: detached.clock.sleep }, { ...detached.request, run: 'run-1' });
    assert.ok(detached.asked.length > 0);
    assert.deepEqual(
      detached.asked,
      detached.asked.map(() => ({ ...LINE, needMb: 0, heavy: true, exclusive: true, run: 'run-1' })),
    );
  });

  it("joins the host lock's line at the step's first arrival when the request carries one, and at now when not (T7748)", async () => {
    const firstArrival = Date.parse('2030-01-08T09:55:00.000Z');
    const adopted = world({ [LOCK_PATH]: OTHERS_LOCK }, 60_000);
    await takeWhenClear(answers(GO), { lock: adopted.lock, clock: adopted.clock, sleep: adopted.clock.sleep }, { ...adopted.request, arrivedAt: firstArrival });
    const fresh = world({ [LOCK_PATH]: OTHERS_LOCK }, 60_000);
    await takeWhenClear(answers(GO), { lock: fresh.lock, clock: fresh.clock, sleep: fresh.clock.sleep }, fresh.request);
    const placesOf = (tickets: readonly string[]): string[] => [...new Set(tickets.map((name) => name.split('-')[0] ?? ''))];
    assert.deepEqual(
      [placesOf(adopted.tickets), placesOf(fresh.tickets)],
      [[String(firstArrival).padStart(15, '0')], [String(Date.parse('2030-01-08T10:00:00.000Z')).padStart(15, '0')]],
    );
  });
});

describe('refusalOf', () => {
  it('records a wait that ran out as timedOut, and a withdrawal or a refusal as itself, each with its reason (T2209)', () => {
    const step = { session: 'po', kind: 'merge', task: 'T12', what: 'merge api: t12-fix-login' } as const;
    const marks = [refusalOf({ kind: 'gaveUp', reason: 'host lock still held' }, step), refusalOf({ kind: 'withdrawn', reason: 'withdrawn' }, step), refusalOf({ kind: 'refused', reason: 'blackout' }, step)];
    assert.deepEqual(marks, [
      { ...step, outcome: 'timedOut', reason: 'host lock still held' },
      { ...step, outcome: 'withdrawn', reason: 'withdrawn' },
      { ...step, outcome: 'refused', reason: 'blackout' },
    ]);
  });
});
