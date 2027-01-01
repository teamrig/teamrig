import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KIT_VERSION } from '../core/version.ts';
import { TimeZone } from '../core/zone.ts';
import { RUN_RECORD_FORMAT, type DetachedRunRecord } from './detached-runs.ts';
import type { AwayShare, HostShare, LockState, LockWaiter, TicketRequest } from './host-lock.ts';
import type { LedgerRecord, QueuedStepRecord, RefusalRecord } from './ledger.ts';
import { FINISHED_SHOWN, mergeViewOf, queueView, type QueueViewInput, type RunningView } from './queue-view.ts';

const AT = Date.parse('2030-01-08T10:30:00.000Z');
const RUN = '20300108-100000-4242';
const LOG = 'C:\\kit\\detached\\20300108-100000-4242.log';

function input(overrides: Partial<QueueViewInput> = {}): QueueViewInput {
  return {
    at: AT,
    lock: { kind: 'free' },
    shares: [],
    aside: [],
    line: [],
    zone: TimeZone.UTC,
    runs: [],
    ledger: [],
    statuses: new Map(),
    logTails: new Map(),
    logOf: (run) => `/kit/detached/${run}.log`,
    ...overrides,
  };
}

function request(overrides: Partial<TicketRequest> = {}): TicketRequest {
  return { kind: 'merge', task: 'T7', priority: 1, class: 'Maintenance', classPct: 25, needMb: 2048, heavy: true, exclusive: false, maxRunMinutes: 45, ...overrides };
}

function share(overrides: Partial<HostShare> = {}): HostShare {
  return { id: 't1', pid: 4242, session: 'alpha', purpose: 'heavy: T7 merge', acquiredAt: '2030-01-08T10:05:00.000Z', expiresAt: '2030-01-08T12:35:00.000Z', reserveMb: 2048, heavy: true, request: request(), ...overrides };
}

function started(overrides: Partial<QueuedStepRecord> = {}): QueuedStepRecord {
  return { type: 'heavy', id: 't1', session: 'alpha', what: 'T7 merge', kind: 'merge', task: 'T7', priority: 1, run: RUN, startedAt: '2030-01-08T10:05:00.000Z', endedAt: null, exitCode: null, ...overrides };
}

function ended(id: string, kind: QueuedStepRecord['kind'], startedAt: string, endedAt: string, exitCode: number, run?: string): QueuedStepRecord {
  return { type: 'heavy', id, session: 'beta', what: `${id} ${kind ?? 'step'}`, ...(kind === undefined ? {} : { kind }), ...(run === undefined ? {} : { run }), startedAt, endedAt, exitCode };
}

const RUN_RECORD: DetachedRunRecord = { v: RUN_RECORD_FORMAT, command: 'merge', id: RUN, team: 'core', session: 'alpha', what: 'T7 merge', log: LOG, pid: 4242, startedAt: '2030-01-08T10:00:00.000Z', runningAt: '2030-01-08T10:05:00.000Z' };

const STATUS = {
  merge: {
    pr: 12,
    url: 'https://example.test/pull/12',
    repo: 'org/kit',
    head: 'abc123',
    checkedAt: '2030-01-08T10:29:00.000Z',
    checks: [{ name: 'test (ubuntu)', status: 'in_progress', conclusion: null, startedAt: '2030-01-08T10:20:00.000Z', completedAt: null, url: 'https://example.test/job/1' }, { name: 5 }],
    verdict: 'waiting',
  },
};

describe('queueView', () => {
  it('prints three empty lists for an empty queue, at the time it is printed (T3364)', () => {
    assert.deepEqual(queueView(input()), { version: 1, at: '2030-01-08T10:30:00.000Z', running: [], waiting: [], finished: [] });
  });

  it('shows a running step joined to its ledger record and its detached run: team, log, run, limit and its read of its checks (T3364)', () => {
    const view = queueView(input({ shares: [share()], runs: [RUN_RECORD], ledger: [started()], statuses: new Map([['t1', STATUS]]) }));
    const running: RunningView = {
      id: 't1',
      session: 'alpha',
      team: 'core',
      task: 'T7',
      priority: 1,
      kind: 'merge',
      what: 'T7 merge',
      run: RUN,
      log: 'C:/kit/detached/20300108-100000-4242.log',
      merge: { pr: 12, url: 'https://example.test/pull/12', repo: 'org/kit', head: 'abc123', checkedAt: '2030-01-08T10:29:00.000Z', checks: [{ name: 'test (ubuntu)', status: 'in_progress', conclusion: null, startedAt: '2030-01-08T10:20:00.000Z', completedAt: null, url: 'https://example.test/job/1' }], verdict: 'waiting' },
      startedAt: '2030-01-08T10:05:00.000Z',
      holdsShipSlot: true,
      limitAt: '2030-01-08T10:50:00.000Z',
      estimateMs: null,
      lane: 'heavy',
      aside: false,
    };
    assert.deepEqual(view.running, [running]);
  });

  it('shows the longer limit of a step fitted to the idle cores, and still none for a share that names no limit (T7734)', () => {
    const { request: _asked, ...unasked } = share({ id: 't2' });
    const view = queueView(input({ shares: [share(), unasked], ledger: [started({ maxRunMinutes: 135 }), started({ id: 't2', maxRunMinutes: 135 })] }));
    assert.deepEqual(new Map(view.running.map((step) => [step.id, step.limitAt])), new Map([['t1', '2030-01-08T12:20:00.000Z'], ['t2', null]]));
  });

  it('shows the lock file holder, a small share and a set-aside merge, oldest start first; only the merge on the host holds the ship slot (T3364)', () => {
    const lock: LockState = { kind: 'held', info: { id: 'whole', pid: 1, session: 'gamma', purpose: 'heavy: deploy api', acquiredAt: '2030-01-08T10:10:00.000Z', expiresAt: '2030-01-08T12:40:00.000Z' } };
    const small: HostShare = { id: 's1', pid: 4242, session: 'alpha', purpose: 'small: lint', acquiredAt: '2030-01-08T10:20:00.000Z', expiresAt: '2030-01-08T10:40:00.000Z', reserveMb: 2048, request: { kind: 'lint', class: 'Maintenance', classPct: 25, needMb: 2048, heavy: false, exclusive: false, maxRunMinutes: 10 } };
    const aside = share({ id: 'm1', acquiredAt: '2030-01-08T10:01:00.000Z' });
    const view = queueView(input({ lock, shares: [small], aside: [aside] }));
    assert.deepEqual(
      view.running.map((step) => [step.id, step.kind, step.what, step.lane, step.aside, step.holdsShipSlot, step.limitAt, step.run, step.log]),
      [
        ['m1', 'merge', 'T7 merge', 'heavy', true, false, '2030-01-08T10:46:00.000Z', null, null],
        ['whole', 'other', 'deploy api', 'heavy', false, false, null, null, null],
        ['s1', 'lint', 'lint', 'small', false, false, '2030-01-08T10:30:00.000Z', null, null],
      ],
    );
  });

  it('shows the line in order, what each waits on in kebab case, joined to its run by its process (T3364)', () => {
    const waiter: LockWaiter = { id: 'w1', pid: 4242, session: 'alpha', purpose: 'heavy: T7 merge', arrivedAt: '2030-01-08T10:00:00.000Z', expiresAt: '2030-01-08T11:00:00.000Z', request: request(), waitingOn: { reason: 'shipSlot', text: 'the ship slot', since: '2030-01-08T10:01:00.000Z' } };
    const older: LockWaiter = { id: 'w2', pid: 7, session: 'beta', purpose: 'heavy: npm test', arrivedAt: '2030-01-08T10:02:00.000Z', expiresAt: '2030-01-08T11:02:00.000Z' };
    const view = queueView(input({ line: [{ waiter, ahead: [] }, { waiter: older, ahead: [waiter] }], runs: [RUN_RECORD], statuses: new Map([['w1', STATUS]]) }));
    assert.deepEqual(view.waiting, [
      { id: 'w1', session: 'alpha', team: 'core', task: 'T7', priority: 1, kind: 'merge', what: 'T7 merge', run: RUN, log: 'C:/kit/detached/20300108-100000-4242.log', merge: null, position: 1, arrivedAt: '2030-01-08T10:00:00.000Z', waitingOn: { reason: 'ship-slot', text: 'the ship slot', since: '2030-01-08T10:01:00.000Z' } },
      { id: 'w2', session: 'beta', team: null, task: null, priority: null, kind: 'other', what: 'npm test', run: null, log: null, merge: null, position: 2, arrivedAt: '2030-01-08T10:02:00.000Z', waitingOn: null },
    ]);
  });

  it('names in what a waiter waits on the holder of now and the count ahead, on the zone it is given (T8438)', () => {
    const lock: LockState = { kind: 'held', info: { id: 'whole', pid: 1, session: 'gamma', purpose: 'heavy: deploy api', kit: KIT_VERSION, acquiredAt: '2030-01-08T10:10:00.000Z', expiresAt: '2030-01-08T12:40:00.000Z' } };
    const first: LockWaiter = { id: 'w1', pid: 7, session: 'beta', purpose: 'heavy: npm test', arrivedAt: '2030-01-08T10:02:00.000Z', expiresAt: '2030-01-08T11:02:00.000Z' };
    const second: LockWaiter = { ...first, id: 'w2', waitingOn: { reason: 'lock', text: 'the host lock', since: '2030-01-08T10:03:00.000Z' } };
    const view = queueView(input({ lock, line: [{ waiter: first, ahead: [] }, { waiter: second, ahead: [first] }] }));
    assert.deepEqual(view.waiting.map((step) => step.waitingOn), [null, { reason: 'lock', text: 'gamma (heavy: deploy api) since 2030-01-08 10:10 UTC; 1 ahead in line', since: '2030-01-08T10:03:00.000Z' }]);
  });

  it('moves a run limit by the time its step spent away, and a set-aside share by the time since it was set aside (T3364, T4218)', () => {
    const back = share({ id: 'b1', awayMs: 5 * 60_000 });
    const away: AwayShare = { ...share({ id: 'a1', awayMs: 2 * 60_000 }), awayAt: '2030-01-08T10:20:00.000Z' };
    const older: AwayShare = share({ id: 'o1' });
    const view = queueView(input({ shares: [back], aside: [away, older] }));
    assert.deepEqual(
      view.running.map((step) => [step.id, step.limitAt]),
      [
        ['b1', '2030-01-08T10:55:00.000Z'],
        ['a1', '2030-01-08T11:02:00.000Z'],
        ['o1', '2030-01-08T10:50:00.000Z'],
      ],
    );
  });

  it("names each step's run by its ticket where one dispatcher process runs many steps (T3364)", () => {
    const runs: DetachedRunRecord[] = [RUN_RECORD, { ...RUN_RECORD, id: 'run-2', team: 'web', what: 'T7 lint', log: 'C:\\kit\\detached\\run-2.log' }];
    const first: LockWaiter = { id: 'w1', pid: 4242, session: 'alpha', purpose: 'small: T7 lint', arrivedAt: '2030-01-08T10:00:00.000Z', expiresAt: '2030-01-08T11:00:00.000Z', request: request({ run: 'run-2' }) };
    const second: LockWaiter = { ...first, id: 'w2', request: request({ run: RUN }) };
    const view = queueView(input({ line: [first, second].map((waiter) => ({ waiter, ahead: [] })), runs }));
    assert.deepEqual(
      view.waiting.map((step) => [step.id, step.what, step.team, step.run, step.log]),
      [
        ['w1', 'T7 lint', 'web', 'run-2', 'C:/kit/detached/run-2.log'],
        ['w2', 'T7 merge', 'core', RUN, 'C:/kit/detached/20300108-100000-4242.log'],
      ],
    );
  });

  it('gives a step whose ticket names no run its own purpose and no run, log or team where its process runs several (T7764)', () => {
    const runs: DetachedRunRecord[] = [RUN_RECORD, { ...RUN_RECORD, id: 'run-2', team: 'web', what: 'merge b', log: 'C:\\kit\\detached\\run-2.log' }, { ...RUN_RECORD, id: 'run-3', what: 'merge c' }];
    const first: LockWaiter = { id: 'w1', pid: 4242, session: 'alpha', purpose: 'merge app', arrivedAt: '2030-01-08T10:00:00.000Z', expiresAt: '2030-01-08T11:00:00.000Z', request: request() };
    const second: LockWaiter = { ...first, id: 'w2', session: 'beta', purpose: 'heavy: T8 merge', request: request({ task: 'T8' }) };
    const view = queueView(input({ shares: [share({ purpose: 'merge site' })], line: [first, second].map((waiter) => ({ waiter, ahead: [] })), runs }));
    assert.deepEqual(
      [...view.running, ...view.waiting].map((step) => [step.id, step.what, step.team, step.run, step.log]),
      [
        ['t1', 'merge site', null, null, null],
        ['w1', 'merge app', null, null, null],
        ['w2', 'T8 merge', null, null, null],
      ],
    );
  });

  it("shows the ended steps and refusals newest first, each step's outcome and its log's last end line (T3364)", () => {
    const refusal: RefusalRecord = { type: 'refusal', id: 'r1', session: 'beta', what: 'T9 build', kind: 'build', task: 'T9', priority: 2, run: 'run-r', queuedAt: '2030-01-08T09:00:00.000Z', endedAt: '2030-01-08T09:58:00.000Z', outcome: 'timedOut', reason: 'host lock still held', lastWait: { cause: 'lock', text: 'the host lock' } };
    const ledger: LedgerRecord[] = [
      started({ id: 'a', run: 'run-a' }),
      { ...started({ id: 'a', run: 'run-a' }), endedAt: '2030-01-08T10:09:00.000Z', exitCode: 0 },
      ended('b', 'test', '2030-01-08T10:00:00.000Z', '2030-01-08T10:08:00.000Z', 3, 'run-b'),
      ended('c', 'test', '2030-01-08T10:00:00.000Z', '2030-01-08T10:07:00.000Z', 1, 'run-c'),
      ended('d', 'build', '2030-01-08T10:00:00.000Z', '2030-01-08T10:06:00.000Z', 124),
      ended('e', undefined, '2030-01-08T10:00:00.000Z', '2030-01-08T10:05:00.000Z', 129),
      refusal,
      { type: 'heavy', id: 'open', session: 'alpha', what: 'open step', startedAt: '2030-01-08T10:20:00.000Z', endedAt: null, exitCode: null },
    ];
    const logTails = new Map([
      ['run-a', 'pushed\nDONE exit 0\n'],
      ['run-b', 'FAILED exit 3\nqueue ended\n'],
      ['run-c', 'running: tests\n'],
    ]);
    const view = queueView(input({ ledger, logTails }));
    assert.deepEqual(
      view.finished.map((step) => [step.id, step.kind, step.startedAt, step.outcome, step.exitCode, step.reason, step.log]),
      [
        ['a', 'merge', '2030-01-08T10:05:00.000Z', 'merged', 0, 'DONE exit 0', '/kit/detached/run-a.log'],
        ['b', 'test', '2030-01-08T10:00:00.000Z', 'failed', 3, 'FAILED exit 3', '/kit/detached/run-b.log'],
        ['c', 'test', '2030-01-08T10:00:00.000Z', 'killed', 1, null, '/kit/detached/run-c.log'],
        ['d', 'build', '2030-01-08T10:00:00.000Z', 'timed-out', 124, null, null],
        ['e', 'other', '2030-01-08T10:00:00.000Z', 'killed', 129, null, null],
        ['r1', 'build', null, 'timed-out', null, 'host lock still held', '/kit/detached/run-r.log'],
      ],
    );
  });

  it(`keeps the newest ${FINISHED_SHOWN} ended steps`, () => {
    const ledger = Array.from({ length: FINISHED_SHOWN + 5 }, (_, at) => ended(`s${at}`, 'test', '2030-01-08T09:00:00.000Z', new Date(Date.parse('2030-01-08T09:00:00.000Z') + (at + 1) * 60_000).toISOString(), 0));
    const finished = queueView(input({ ledger })).finished;
    assert.deepEqual([finished.length, finished[0]?.id, finished.at(-1)?.id], [FINISHED_SHOWN, `s${FINISHED_SHOWN + 4}`, 's5']);
  });

  it('estimates a running step by the median run time of the passed steps of its kind, and gives none under three (T3364)', () => {
    const minutes = (id: string, kind: QueuedStepRecord['kind'], length: number, exitCode = 0): QueuedStepRecord => ended(id, kind, '2030-01-08T09:00:00.000Z', new Date(Date.parse('2030-01-08T09:00:00.000Z') + length * 60_000).toISOString(), exitCode);
    const ledger = [minutes('m1', 'merge', 4), minutes('m2', 'merge', 10), minutes('m3', 'merge', 6), minutes('m4', 'merge', 8), minutes('m5', 'merge', 90, 1), minutes('t1', 'test', 3), minutes('t2', 'test', 5)];
    const shares = [share(), share({ id: 'x', request: request({ kind: 'test' }) })];
    assert.deepEqual(queueView(input({ shares, ledger })).running.map((step) => step.estimateMs), [7 * 60_000, null]);
    assert.deepEqual(queueView(input({ shares, ledger: ledger.slice(1) })).running.map((step) => step.estimateMs), [8 * 60_000, null]);
  });
});

describe('mergeViewOf', () => {
  it("reads a status file's merge block, leaving out a bad check, and none from a file with no readable block (T3364)", () => {
    assert.deepEqual(mergeViewOf({ merge: { pr: null, url: null, repo: 'org/kit', head: null, checkedAt: null, checks: [] } }), { pr: null, url: null, repo: 'org/kit', head: null, checkedAt: null, checks: [], verdict: null });
    assert.equal(mergeViewOf(STATUS)?.checks.length, 1);
    for (const bad of [undefined, 'merge', { merge: 'x' }, { merge: { ...STATUS.merge, repo: 3 } }, { merge: { ...STATUS.merge, pr: '12' } }, { merge: { ...STATUS.merge, checks: 'none' } }]) {
      assert.equal(mergeViewOf(bad), null);
    }
  });
});
