import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AdmissionRules } from './admission.ts';
import type { HostShare, LockHolder, LockWaiter, TicketRequest } from './host-lock.ts';
import type { StepKind } from './process-request.ts';
import { holdOf, isBesideHeavy, waitBeforeTurn, waitOnShares, type Hold } from './turn.ts';

const LATER = '2030-01-08T12:00:00.000Z';
const SMALL: Hold = { kind: 'small', cap: 2 };
const HEAVY: Hold = { kind: 'heavy', cap: 2 };
const WHOLE: Hold = { kind: 'whole' };

const FIRST: LockWaiter = { id: 'first', pid: 1, session: 'po', purpose: 'test', arrivedAt: '2030-01-08T09:00:00.000Z', expiresAt: LATER };
const HELD: LockHolder = { kind: 'held', info: { id: 'lock', pid: 1, session: 'po', purpose: 'deploy', acquiredAt: '2030-01-08T09:30:00.000Z', expiresAt: LATER } };
const UNKNOWN: LockHolder = { kind: 'unknown' };

function asks(kind: StepKind, repo?: string): TicketRequest {
  return { kind, class: 'Improvements', classPct: 50, needMb: 100, heavy: true, exclusive: false, ...(repo === undefined ? {} : { repo }) };
}

function share(id: string, over: Partial<HostShare> = {}): HostShare {
  return { id, pid: 1, session: 'po', purpose: 'test', acquiredAt: '2030-01-08T09:30:00.000Z', expiresAt: LATER, reserveMb: 100, ...over };
}

const noAllCore = (): boolean => false;
const testsTakeAll = (kind: StepKind | undefined): boolean => kind === 'test';

describe('holdOf', () => {
  const PIPELINE: AdmissionRules = { mode: 'pipeline', agingMinutes: 0, memoryPassMinutes: 15, perSessionRunning: 2, maxHeavyParallel: 3, maxSmallParallel: 4, defaultClass: 'Improvements' };
  const SERIAL: AdmissionRules = { ...PIPELINE, mode: 'serial' };
  const need = { shares: true, reserveMb: 100 };

  it('gives a light step nothing yet, whatever else it asks', () => {
    for (const rules of [PIPELINE, SERIAL, undefined]) {
      assert.deepEqual(holdOf({ light: true, exclusive: true, need }, rules), { kind: 'away' });
    }
  });

  it('gives an exclusive step the whole host, also one whose need is small', () => {
    for (const rules of [PIPELINE, SERIAL, undefined]) {
      assert.deepEqual(holdOf({ exclusive: true, need }, rules), WHOLE);
    }
  });

  it('gives a small step a share, capped in pipeline mode alone', () => {
    assert.deepEqual(holdOf({ need }, PIPELINE), { kind: 'small', cap: 4 });
    assert.deepEqual(holdOf({ need }, SERIAL), { kind: 'small', cap: undefined });
    assert.deepEqual(holdOf({ need }, undefined), { kind: 'small', cap: undefined });
  });

  it('gives any other step a heavy share in pipeline mode, else the whole host', () => {
    for (const ask of [{}, { need: { ...need, shares: false } }]) {
      assert.deepEqual(holdOf(ask, PIPELINE), { kind: 'heavy', cap: 3 });
      assert.deepEqual(holdOf(ask, SERIAL), WHOLE);
      assert.deepEqual(holdOf(ask, undefined), WHOLE);
    }
  });
});

describe('waitBeforeTurn', () => {
  it('has a step wait on a live lock, whoever is first in line', () => {
    assert.equal(waitBeforeTurn(HELD, undefined, true), HELD);
    assert.equal(waitBeforeTurn(HELD, FIRST, true), HELD);
  });

  it('has a step wait on the first ahead of it once the lock is free', () => {
    assert.deepEqual(waitBeforeTurn(undefined, FIRST, false), { kind: 'queued', first: FIRST });
    assert.equal(waitBeforeTurn(undefined, undefined, false), undefined);
  });

  it('lets only the first in line pass a lock that names nobody, once it may remove it', () => {
    assert.equal(waitBeforeTurn(UNKNOWN, undefined, false), UNKNOWN);
    assert.equal(waitBeforeTurn(UNKNOWN, FIRST, true), UNKNOWN);
    assert.equal(waitBeforeTurn(UNKNOWN, undefined, true), undefined);
  });
});

describe('waitOnShares', () => {
  it('keeps a step that moves a main branch out while another of its repository shares the host, before any cap', () => {
    const ship = share('ship', { request: asks('merge', 'a/one') });
    const full = [ship, share('other')];
    assert.deepEqual(waitOnShares(asks('merge', 'a/one'), SMALL, full, noAllCore), { kind: 'shipSlot', running: [ship] });
    assert.equal(waitOnShares(asks('merge', 'a/two'), HEAVY, full, noAllCore), undefined);
    assert.equal(waitOnShares(asks('lint', 'a/one'), HEAVY, full, noAllCore), undefined);
  });

  it('counts the small steps alone against the small cap, and none where there is no cap', () => {
    const small = [share('s1'), share('s2')];
    const mixed = [share('s1'), share('h1', { heavy: true })];
    assert.deepEqual(waitOnShares(undefined, SMALL, small, noAllCore), { kind: 'smallCap', cap: 2, running: small });
    assert.equal(waitOnShares(undefined, SMALL, mixed, noAllCore), undefined);
    assert.equal(waitOnShares(undefined, { kind: 'small', cap: undefined }, small, noAllCore), undefined);
  });

  it('counts the heavy steps alone against the heavy cap', () => {
    const heavy = [share('h1', { heavy: true }), share('h2', { heavy: true })];
    assert.deepEqual(waitOnShares(asks('build'), HEAVY, [...heavy, share('s1')], noAllCore), { kind: 'heavyCap', cap: 2, running: heavy });
    assert.equal(waitOnShares(asks('build'), HEAVY, [share('s1'), share('s2'), share('s3')], noAllCore), undefined);
  });

  it('keeps a heavy step that takes every core from another such heavy step, below the cap', () => {
    const tests = share('tests', { heavy: true, request: asks('test') });
    const build = share('build', { heavy: true, request: asks('build') });
    assert.deepEqual(waitOnShares(asks('test'), HEAVY, [tests], testsTakeAll), { kind: 'allCore', running: [tests] });
    assert.equal(waitOnShares(asks('test'), HEAVY, [build], testsTakeAll), undefined);
    assert.equal(waitOnShares(asks('build'), HEAVY, [tests], testsTakeAll), undefined);
    assert.equal(waitOnShares(asks('test'), SMALL, [tests], testsTakeAll), undefined);
  });

  it('keeps a step that takes the whole host, or holds none of it yet, from nothing', () => {
    const shares = [share('ship', { heavy: true, request: asks('merge') }), share('h2', { heavy: true }), share('s1'), share('s2')];
    assert.equal(waitOnShares(asks('merge'), WHOLE, shares, testsTakeAll), undefined);
    assert.equal(waitOnShares(asks('merge'), { kind: 'away' }, shares, testsTakeAll), undefined);
  });
});

describe('isBesideHeavy', () => {
  it('holds for a heavy step beside another heavy one alone', () => {
    const heavy = [share('h1', { heavy: true })];
    assert.equal(isBesideHeavy(HEAVY, heavy), true);
    assert.equal(isBesideHeavy(HEAVY, [share('s1')]), false);
    assert.equal(isBesideHeavy(SMALL, heavy), false);
    assert.equal(isBesideHeavy(WHOLE, heavy), false);
    assert.equal(isBesideHeavy({ kind: 'away' }, heavy), false);
  });
});
