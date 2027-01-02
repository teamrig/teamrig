import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { KIT_VERSION } from '../core/version.ts';
import type { HostCpu } from '../delivery/cpu.ts';
import type { FollowWaiter } from '../delivery/follow-waits.ts';
import type { HostShare, LockWaiter } from '../delivery/host-lock.ts';
import type { LedgerRecord } from '../delivery/ledger.ts';
import type { ProcessRow } from '../delivery/memory.ts';
import { CliHarness, KIT, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { BUSY_HOLDERS, BUSY_HOLDERS_TEXT, FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';

const LOCK = join(KIT, 'host.lock');
const LEDGER = join(TEAM_HOME, 'state', 'deploys', 'ledger.jsonl');
const MB = 2 ** 20;
/** A team that names `delivery.queue.admission` pipeline, the default, so its line is let in by admission order. */
const PIPELINE = { ...TEAM, delivery: { queue: { admission: 'pipeline' } } };
const HOLDER = 9001;
const SHARER = 9002;
const WAITER = 9003;
const OLDER_WAITER = 9004;

/** Each of `pids` runs, so a lock, share or ticket naming it is live. */
function running(...pids: readonly number[]): FakeSessionProcesses {
  return pids.reduce((processes, pid) => processes.add({ pid, parentPid: 1, name: 'node', commandLine: 'node cli.ts queue' }), new FakeSessionProcesses());
}

/** A process of `mb` MB under `parent`. */
function row(pid: number, parent: number, mb: number): ProcessRow {
  return { pid, parent, bytes: mb * MB };
}

/** lead's heavy build, holding the lock since 09:48 UTC. */
const HELD = { token: 'held', pid: HOLDER, session: 'lead', purpose: 'heavy: build', kit: KIT_VERSION, acquiredAt: '2030-01-08T09:48:00.000Z', expiresAt: '2030-01-08T12:18:00.000Z' };

/** alpha's small lint step, sharing the host since 09:57 UTC with 2048 MB held for it. */
const SHARE: HostShare = { id: 'share1', pid: SHARER, session: 'alpha', purpose: 'heavy: lint', kit: KIT_VERSION, acquiredAt: '2030-01-08T09:57:00.000Z', expiresAt: '2030-01-08T10:07:00.000Z', reserveMb: 2048 };

/** bravo's test, in line since 09:55 UTC and waiting on lead's build since then. */
const TESTS: LockWaiter = {
  id: 'w1',
  pid: WAITER,
  session: 'bravo',
  purpose: 'heavy: test',
  kit: KIT_VERSION,
  arrivedAt: '2030-01-08T09:55:00.000Z',
  expiresAt: '2030-01-08T10:55:10.000Z',
  stopsOnWithdraw: true,
  waitingOn: { reason: 'lock', text: 'lead (heavy: build) since 2030-01-08 11:48 IST', since: '2030-01-08T09:55:00.000Z' },
};

/** alpha's specs, in line since 09:59 UTC as an older teamrig queued them: its ticket names no cause. */
const OLDER: LockWaiter = { id: 'w2', pid: OLDER_WAITER, session: 'alpha', purpose: 'heavy: specs', arrivedAt: '2030-01-08T09:59:00.000Z', expiresAt: '2030-01-08T10:59:10.000Z' };

/** Writes each waiter's ticket as teamrig stores it: the id under `token`, the arrival leading its name. */
async function queued(kit: CliHarness, ...waiters: readonly LockWaiter[]): Promise<void> {
  for (const { id, ...rest } of waiters) {
    await kit.files.write(join(`${LOCK}.queue`, `${String(Date.parse(rest.arrivedAt)).padStart(15, '0')}-${id}.json`), JSON.stringify({ token: id, ...rest }));
  }
}

async function shared(kit: CliHarness, share: HostShare): Promise<void> {
  const { id, ...rest } = share;
  await kit.files.write(join(`${LOCK}.shared`, `${id}.json`), JSON.stringify({ token: id, ...rest }));
}

/** bravo's api tests, refused at 09:30 UTC after a 30-minute wait. */
const REFUSED_TODAY: LedgerRecord = {
  type: 'refusal',
  id: 'r1',
  session: 'bravo',
  what: 'test api',
  queuedAt: '2030-01-08T09:00:00.000Z',
  endedAt: '2030-01-08T09:30:00.000Z',
  outcome: 'timedOut',
  reason: 'host lock still held by lead (heavy: build) since 2030-01-08 10:48 IST',
  lastWait: { cause: 'lock', text: 'lead (heavy: build) since 2030-01-08 10:48 IST' },
};

const NO_STEPS = ['FROZEN none', 'RUNNING none', 'WAITING none', 'REFUSED in the last 24h: none'];
const PIPELINE_FREEZES = join(KIT, 'pipeline-freezes.json');

describe('teamrig pipeline', () => {
  it("says on a quiet host its free memory, RAM and floor, and that nothing runs, waits or was refused, where it lists no processes", async () => {
    const kit = new CliHarness(TEAM);
    const memory = new FakeHostMemory(16000).lists(undefined);
    const result = await kit.run(['pipeline'], { memory });
    assert.deepEqual(result, { code: 0, stdout: ['HOST 16000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); CPU 100% idle', ...NO_STEPS], stderr: [] });
  });

  it("says the host's CPU idle share and the cores the running steps' trees kept busy over the read gap (T7734)", async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(LOCK, JSON.stringify(HELD));
    const before = [{ ...row(HOLDER, 1, 100), cpuMs: 1000 }, { ...row(9101, HOLDER, 2900), cpuMs: 5000 }, { ...row(7, 1, 9000), cpuMs: 90_000 }];
    // 2 s later: the holder used 500 ms, its child 3500 ms, a child started in between 1000 ms; pid 7 is no step's.
    const after = [{ ...row(HOLDER, 1, 100), cpuMs: 1500 }, { ...row(9101, HOLDER, 2900), cpuMs: 8500 }, { ...row(9103, HOLDER, 0), cpuMs: 1000 }, { ...row(7, 1, 9000), cpuMs: 99_000 }];
    const memory = new FakeHostMemory(16000).listsInTurn(before, after);
    const result = await kit.run(['pipeline'], { memory, cpu: new FakeHostCpu(15), sessionProcesses: running(HOLDER) });
    assert.equal(result.stdout[0], "HOST 16000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); CPU 15% idle; the running steps' trees use 3000 MB, 2.5 cores");
  });

  it("lists every process twice while a step runs, its cores over the time between the lists and not the read gap alone (T8494)", async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(LOCK, JSON.stringify(HELD));
    // Each list takes 12 s, as on a full host: with the 2 s gap, 14 s pass between the ends of the two.
    const memory = new FakeHostMemory(16000)
      .listsInTurn([{ ...row(HOLDER, 1, 100), cpuMs: 1000 }], [{ ...row(HOLDER, 1, 100), cpuMs: 36_000 }])
      .listsWhile(() => kit.clock.advance(12_000))
      .holds(BUSY_HOLDERS);
    const result = await kit.run(['pipeline'], { memory, cpu: new FakeHostCpu(15), sessionProcesses: running(HOLDER) });
    assert.deepEqual(result.stdout.slice(0, 2), [
      "HOST 16000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); CPU 15% idle; the running steps' trees use 100 MB, 2.5 cores",
      `  ${BUSY_HOLDERS_TEXT}`,
    ]);
    assert.equal(memory.processLists + memory.holderLooks, 2);
  });

  it('lists every process once while no step runs, and still names the top memory holders (T8494)', async () => {
    const kit = new CliHarness(TEAM);
    const memory = new FakeHostMemory(16000).lists([row(7, 1, 9000)]).holds(BUSY_HOLDERS);
    const result = await kit.run(['pipeline'], { memory });
    assert.equal(result.stdout[1], `  ${BUSY_HOLDERS_TEXT}`);
    assert.equal(memory.processLists + memory.holderLooks, 1);
  });

  it('leaves the cores out where the clock was set back between the two lists (T8494)', async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(LOCK, JSON.stringify(HELD));
    const memory = new FakeHostMemory(16000)
      .listsInTurn([{ ...row(HOLDER, 1, 100), cpuMs: 1000 }], [{ ...row(HOLDER, 1, 100), cpuMs: 6000 }])
      .listsWhile(() => kit.clock.advance(-12_000));
    const result = await kit.run(['pipeline'], { memory, cpu: new FakeHostCpu(15), sessionProcesses: running(HOLDER) });
    assert.equal(result.stdout[0], "HOST 16000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); CPU 15% idle; the running steps' trees use 100 MB");
  });

  it("leaves the CPU out where the host's CPU time did not move, and the cores where it lists no CPU time (T7734)", async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(LOCK, JSON.stringify(HELD));
    const memory = new FakeHostMemory(16000).lists([row(HOLDER, 1, 100)]);
    const still: HostCpu = { times: () => ({ idleMs: 0, totalMs: 0 }), cores: () => 8 };
    const result = await kit.run(['pipeline'], { memory, cpu: still, sessionProcesses: running(HOLDER) });
    assert.equal(result.stdout[0], "HOST 16000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); the running steps' trees use 100 MB");
  });

  it('names the floor a small host keeps free as an eighth of its RAM, under the config (T5676)', async () => {
    const kit = new CliHarness(TEAM);
    const memory = new FakeHostMemory(3038).lists(undefined);
    memory.total = 7168;
    const result = await kit.run(['pipeline'], { memory });
    assert.equal(result.stdout[0], "HOST 3038 MB free of 7168 MB, 896 MB kept free (an eighth of the host, under delivery.queue.memoryFloorMb's 4096); CPU 100% idle");
  });

  it("shows the host, the lock's holder and the small steps with their trees, the line with what each waits on, and the last day's refusals on the team's clock", async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(LOCK, JSON.stringify(HELD));
    await shared(kit, SHARE);
    await queued(kit, TESTS, OLDER);
    const refusedBefore: LedgerRecord = { ...REFUSED_TODAY, id: 'r0', endedAt: '2030-01-07T09:59:00.000Z', queuedAt: '2030-01-07T09:00:00.000Z' };
    const ran: LedgerRecord = { type: 'heavy', id: 's1', session: 'alpha', what: 'build', startedAt: '2030-01-08T09:00:00.000Z', endedAt: null, exitCode: null };
    await kit.files.write(LEDGER, [refusedBefore, ran, REFUSED_TODAY].map((record) => JSON.stringify(record)).join('\n') + '\n');
    const rows = [row(HOLDER, 1, 100), row(9101, HOLDER, 2900), row(SHARER, 1, 50), row(9102, SHARER, 450), row(7, 1, 9000)];
    const memory = new FakeHostMemory(7000).lists(rows, { usedMb: 30000, limitMb: 48000 }).holds(BUSY_HOLDERS);
    const result = await kit.run(['pipeline'], { memory, sessionProcesses: running(HOLDER, SHARER, WAITER, OLDER_WAITER), timeZone: 'Asia/Jerusalem' });
    assert.deepEqual(result, {
      code: 0,
      stdout: [
        "HOST 7000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); CPU 100% idle; commit charge 30000 of 48000 MB; 2048 MB held for 1 small step; the running steps' trees use 3500 MB",
        `  ${BUSY_HOLDERS_TEXT}`,
        'FROZEN none',
        'RUNNING 2',
        '  lead (heavy: build) holds the lock, for 12m, its tree uses 3000 MB',
        '  alpha (heavy: lint) shares the host, 2048 MB held for it, for 3m, its tree uses 500 MB',
        'WAITING 2',
        '  1. bravo (heavy: test) for 5m, on lock since 2030-01-08 11:55 IST: lead (heavy: build) since 2030-01-08 11:48 IST',
        '  2. alpha (heavy: specs) for 1m: its ticket names no cause (before its first look, or an older teamrig)',
        'REFUSED in the last 24h: 1',
        '  2030-01-08 11:30 IST bravo (test api) timedOut after 30m: host lock still held by lead (heavy: build) since 2030-01-08 10:48 IST',
      ],
      stderr: [],
    });
  });

  it('lists the steps waiting on the tasks they follow apart from the line, leaving out one whose process ended (T3461)', async () => {
    const kit = new CliHarness(TEAM);
    const looked: FollowWaiter = {
      id: 'f1',
      pid: WAITER,
      session: 'bravo',
      purpose: 'merge app',
      arrivedAt: '2030-01-08T09:50:00.000Z',
      follows: ['T12', 'T15'],
      waitingOn: { text: 'T12 is in review', since: '2030-01-08T09:58:00.000Z' },
    };
    const fresh: FollowWaiter = { id: 'f2', pid: OLDER_WAITER, session: 'alpha', purpose: 'heavy: specs', arrivedAt: '2030-01-08T09:59:00.000Z', follows: ['T7'] };
    const gone: FollowWaiter = { ...fresh, id: 'f3', pid: 9999 };
    for (const waiter of [looked, fresh, gone]) {
      await kit.files.write(join(`${LOCK}.after`, `${waiter.id}.json`), JSON.stringify(waiter));
    }
    const memory = new FakeHostMemory(16000).lists(undefined);
    const result = await kit.run(['pipeline'], { memory, sessionProcesses: running(WAITER, OLDER_WAITER) });
    assert.deepEqual(result.stdout.slice(1), [
      'FROZEN none',
      'RUNNING none',
      'WAITING none',
      'WAITING ON TASKS 2',
      '  bravo (merge app) after T12, T15, for 10m, since 2030-01-08 09:58 UTC: T12 is in review',
      '  alpha (heavy: specs) after T7, for 1m: before its first look',
      'REFUSED in the last 24h: none',
    ]);
  });

  it('calls a lock whose process ended free, leaving it in place, and leaves out tree use where the host lists no processes', async () => {
    const kit = new CliHarness(TEAM);
    const stale = JSON.stringify(HELD);
    await kit.files.write(LOCK, stale);
    await shared(kit, SHARE);
    const memory = new FakeHostMemory(16000).lists(undefined);
    const result = await kit.run(['pipeline'], { memory, sessionProcesses: running(SHARER) });
    assert.deepEqual(result.stdout, [
      "HOST 16000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); CPU 100% idle; 2048 MB held for 1 small step; the running steps' trees unknown (the host lists no processes)",
      'FROZEN none',
      'RUNNING 1',
      '  the host lock is free: the lock of lead (heavy: build) since 2030-01-08 09:48 UTC is stale, and the next step removes it',
      '  alpha (heavy: lint) shares the host, 2048 MB held for it, for 3m',
      ...NO_STEPS.slice(2),
    ]);
    assert.equal(kit.files.get(LOCK), stale);
  });

  it('counts the heavy steps sharing the host apart from the small ones (T2210)', async () => {
    const kit = new CliHarness(TEAM);
    await shared(kit, SHARE);
    await shared(kit, { ...SHARE, id: 'share2', session: 'bravo', purpose: 'heavy: build', reserveMb: 4096, heavy: true });
    const memory = new FakeHostMemory(16000).lists(undefined);
    const result = await kit.run(['pipeline'], { memory, sessionProcesses: running(SHARER) });
    assert.equal(
      result.stdout[0],
      "HOST 16000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); CPU 100% idle; 6144 MB held for 1 heavy step and 1 small step; the running steps' trees unknown (the host lists no processes)",
    );
  });

  it('names the tabs still loading with the MB held for them, leaving a hold that ran out in place (T2199)', async () => {
    const kit = new CliHarness(TEAM);
    await shared(kit, SHARE);
    const tab = { team: 'alpha', needCommittedMb: 3000, openedAt: '2030-01-08T09:58:00.000Z', expiresAt: '2030-01-08T10:03:00.000Z' };
    const loaded = JSON.stringify({ ...tab, id: 't0', session: 'docs', needMb: 900, expiresAt: '2030-01-08T09:59:00.000Z' });
    await kit.files.write(join(`${LOCK}.tabs`, 't0.json'), loaded);
    await kit.files.write(join(`${LOCK}.tabs`, 't1.json'), JSON.stringify({ ...tab, id: 't1', session: 'web', needMb: 1500 }));
    await kit.files.write(join(`${LOCK}.tabs`, 't2.json'), JSON.stringify({ ...tab, id: 't2', team: 'bravo', session: 'api', needMb: 1000, openedAt: '2030-01-08T09:59:00.000Z' }));
    const memory = new FakeHostMemory(16000).lists(undefined);
    const result = await kit.run(['pipeline'], { memory, sessionProcesses: running(SHARER) });
    assert.equal(
      result.stdout[0],
      "HOST 16000 MB free of 32768 MB, 4096 MB kept free (delivery.queue.memoryFloorMb); CPU 100% idle; 2048 MB held for 1 small step; 2500 MB held for 2 tabs still loading (alpha/web, bravo/api); the running steps' trees unknown (the host lists no processes)",
    );
    assert.equal(kit.files.get(join(`${LOCK}.tabs`, 't0.json')), loaded);
  });

  it('names a heavy step sharing the host as one, and shows the line in the order steps are let in, not arrival (T2210)', async () => {
    const kit = new CliHarness(PIPELINE);
    await shared(kit, { ...SHARE, purpose: 'heavy: build', reserveMb: 4096, heavy: true });
    const urgent: LockWaiter = { ...OLDER, request: { kind: 'test', task: 'T7', priority: 1, class: 'Maintenance', classPct: 25, needMb: 0, heavy: true, exclusive: false } };
    await queued(kit, TESTS, urgent);
    const memory = new FakeHostMemory(16000).lists(undefined);
    const result = await kit.run(['pipeline'], { memory, sessionProcesses: running(SHARER, WAITER, OLDER_WAITER), timeZone: 'Asia/Jerusalem' });
    assert.deepEqual(result.stdout.slice(2, 7), [
      'RUNNING 1',
      '  alpha (heavy: build) shares the host as a heavy step, 4096 MB held for it, for 3m',
      'WAITING 2',
      '  1. alpha (heavy: specs) for 1m: its ticket names no cause (before its first look, or an older teamrig)',
      '  2. bravo (heavy: test) for 5m, on lock since 2030-01-08 11:55 IST: lead (heavy: build) since 2030-01-08 11:48 IST',
    ], "alpha's p1 step goes before bravo's, which names no request and so counts at p2");
  });

  it('lists the pipeline freezes not yet ended on the team clock, saying which hold now, and an unreadable freezes file (T2211)', async () => {
    const kit = new CliHarness(TEAM);
    const freeze = { session: 'po', reason: 'PC down', at: '2030-01-08T08:00:00.000Z' };
    const freezes = [
      { ...freeze, id: 'F1', from: '2030-01-07T09:00:00.000Z', to: '2030-01-07T10:00:00.000Z' },
      { ...freeze, id: 'F2', from: '2030-01-08T09:00:00.000Z', to: '2030-01-08T12:00:00.000Z', kinds: ['merge', 'deploy'] },
      { ...freeze, id: 'F3', from: '2030-01-09T00:00:00.000Z', to: '2030-01-09T02:00:00.000Z', session: 'teamrig', reason: 'backup' },
    ];
    await kit.files.write(PIPELINE_FREEZES, JSON.stringify(freezes));
    const memory = new FakeHostMemory(16000).lists(undefined);
    const result = await kit.run(['pipeline'], { memory, timeZone: 'Asia/Jerusalem' });
    assert.deepEqual(result.stdout.slice(1, 4), [
      'FROZEN 2',
      '  F2 2030-01-08 11:00 IST → 2030-01-08 14:00 IST, merge,deploy, by po (PC down), holding now',
      '  F3 2030-01-09 02:00 IST → 2030-01-09 04:00 IST, all steps, by teamrig (backup)',
    ]);
    await kit.files.write(PIPELINE_FREEZES, '{');
    const unreadable = await kit.run(['pipeline'], { memory });
    assert.equal(unreadable.stdout[1], `FROZEN unknown: the pipeline freezes in ${PIPELINE_FREEZES} are unreadable (not JSON), so every new step is refused`);
  });
});
