import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HostLockInfo, HostShare, LockState, LockWaiter, TicketRequest } from './host-lock.ts';
import { isLineSample, LINE_SAMPLE_FORMAT, lineSampleOf, UNKNOWN_CAUSE, type LineSampleCaps } from './line-sample.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import type { StepKind } from './process-request.ts';
import type { WaitCause } from './wait-cause.ts';

const NOW = Date.parse('2026-11-30T08:00:00.000Z');
const CAPS: LineSampleCaps = { heavy: 2, small: 4 };

function requestOf(kind: StepKind, heavy: boolean, exclusive = false): TicketRequest {
  return { kind, class: 'Improvements', classPct: 50, needMb: 1024, heavy, exclusive };
}

function infoOf(id: string): HostLockInfo {
  return {
    id,
    pid: 100,
    session: 'tr-a',
    purpose: `step ${id}`,
    acquiredAt: '2026-11-30T07:50:00.000Z',
    expiresAt: '2026-11-30T09:50:00.000Z',
  };
}

function shareOf(id: string, request?: TicketRequest): HostShare {
  return {
    ...infoOf(id),
    reserveMb: 1024,
    ...(request === undefined ? {} : { heavy: request.heavy, request }),
  };
}

function waiterOf(id: string, reason?: WaitCause, request?: TicketRequest): LockWaiter {
  return {
    id,
    pid: 200,
    session: 'tr-b',
    purpose: `wait ${id}`,
    arrivedAt: '2026-11-30T07:55:00.000Z',
    expiresAt: '2026-11-30T09:55:00.000Z',
    ...(request === undefined ? {} : { request }),
    ...(reason === undefined ? {} : { waitingOn: { reason, text: `waits on ${reason}`, since: '2026-11-30T07:56:00.000Z' } }),
  };
}

const FREE: LockState = { kind: 'free' };

describe('lineSampleOf', () => {
  it('samples an idle host as nothing running and nothing waiting, with no front', () => {
    const sample = lineSampleOf({ state: FREE, shares: [], line: [] }, CAPS, NOW);

    assert.deepEqual(sample, {
      v: LINE_SAMPLE_FORMAT,
      at: '2026-11-30T08:00:00.000Z',
      running: { lock: false, heavy: 0, small: 0, ship: 0 },
      caps: CAPS,
      waiting: 0,
      causes: {},
    });
    assert.equal(isLineSample(sample), true);
  });

  it('counts the lock holder as a heavy step beside the heavy shares, and the ship shares apart', () => {
    const state: LockState = { kind: 'held', info: infoOf('lock') };
    const shares = [shareOf('h1', requestOf('test', true)), shareOf('s1', requestOf('merge', false)), shareOf('s2')];

    const sample = lineSampleOf({ state, shares, line: [] }, CAPS, NOW);

    assert.deepEqual(sample.running, { lock: true, heavy: 2, small: 2, ship: 1 });
  });

  it('counts a lock no one can be named for as held', () => {
    const sample = lineSampleOf({ state: { kind: 'unknown' }, shares: [], line: [] }, CAPS, NOW);

    assert.deepEqual(sample.running, { lock: true, heavy: 1, small: 0, ship: 0 });
  });

  it('counts a stale lock as no lock: its holder is gone', () => {
    const sample = lineSampleOf({ state: { kind: 'stale', info: infoOf('old') }, shares: [], line: [] }, CAPS, NOW);

    assert.deepEqual(sample.running, { lock: false, heavy: 0, small: 0, ship: 0 });
  });

  it('counts every waiter under the cause its ticket named, and one that named none as unknown', () => {
    const line = [waiterOf('w1', 'memory'), waiterOf('w2', 'memory'), waiterOf('w3', 'shipSlot'), waiterOf('w4')];

    const sample = lineSampleOf({ state: FREE, shares: [], line }, CAPS, NOW);

    assert.equal(sample.waiting, 4);
    assert.deepEqual(sample.causes, { memory: 2, shipSlot: 1, [UNKNOWN_CAUSE]: 1 });
    assert.equal(isLineSample(sample), true);
  });

  it('names the first waiter as the front, with what it asks and since when it waits on its cause', () => {
    const line = [waiterOf('w1', 'heavyCap', requestOf('ship', true, true)), waiterOf('w2', 'line')];

    const sample = lineSampleOf({ state: FREE, shares: [], line }, CAPS, NOW);

    assert.deepEqual(sample.front, {
      id: 'w1',
      session: 'tr-b',
      purpose: 'wait w1',
      heavy: true,
      exclusive: true,
      ship: true,
      reason: 'heavyCap',
      since: '2026-11-30T07:56:00.000Z',
    });
    assert.equal(isLineSample(sample), true);
  });

  it('leaves the request and the cause out of a front whose ticket names neither (an older kit)', () => {
    const sample = lineSampleOf({ state: FREE, shares: [], line: [waiterOf('w1')] }, CAPS, NOW);

    assert.deepEqual(sample.front, { id: 'w1', session: 'tr-b', purpose: 'wait w1', ship: false });
    assert.equal(isLineSample(sample), true);
  });
});

describe('the line sample format', () => {
  /** The fields each format writes: a field added at any depth is a new format (CONTRIBUTING, Stored files). */
  const WRITTEN: Readonly<Record<typeof LINE_SAMPLE_FORMAT, readonly string[]>> = {
    1: [
      'at',
      'caps.heavy',
      'caps.small',
      'causes.*',
      'front.exclusive',
      'front.heavy',
      'front.id',
      'front.purpose',
      'front.reason',
      'front.session',
      'front.ship',
      'front.since',
      'running.heavy',
      'running.lock',
      'running.ship',
      'running.small',
      'v',
      'waiting',
    ],
  };

  it('writes exactly the fields of its format', () => {
    const line = [waiterOf('w1', 'heavyCap', requestOf('ship', true, true)), waiterOf('w2', 'memory')];
    const sample = lineSampleOf({ state: { kind: 'held', info: infoOf('lock') }, shares: [shareOf('h1', requestOf('test', true))], line }, CAPS, NOW);

    assert.deepEqual(fieldPaths(JSON.parse(JSON.stringify(sample)), new Set(['causes'])), WRITTEN[LINE_SAMPLE_FORMAT]);
  });
});

describe('isLineSample', () => {
  const sample = lineSampleOf({ state: FREE, shares: [], line: [waiterOf('w1', 'lock')] }, CAPS, NOW);

  it('refuses another format, a bad time, a cause it does not know and a negative count', () => {
    assert.equal(isLineSample({ ...sample, v: 2 }), false);
    assert.equal(isLineSample({ ...sample, at: 'yesterday' }), false);
    assert.equal(isLineSample({ ...sample, causes: { weather: 1 } }), false);
    assert.equal(isLineSample({ ...sample, waiting: -1 }), false);
    assert.equal(isLineSample({ ...sample, running: { lock: 'yes', heavy: 0, small: 0, ship: 0 } }), false);
    assert.equal(isLineSample({ ...sample, front: { ...sample.front, reason: 'weather' } }), false);
    assert.equal(isLineSample('sample'), false);
  });
});
