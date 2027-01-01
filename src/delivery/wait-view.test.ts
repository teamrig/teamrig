import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KIT_VERSION } from '../core/version.ts';
import { TimeZone } from '../core/zone.ts';
import type { HostLockInfo, HostShare, LockWaiter, WaitingOn } from './host-lock.ts';
import { liveWaitText, type HostNow } from './wait-view.ts';

const SINCE = '2030-01-08T10:00:00.000Z';
const INFO: HostLockInfo = { id: 'h1', pid: 7, session: 'po', purpose: 'heavy: build', kit: KIT_VERSION, acquiredAt: '2030-01-08T09:50:00.000Z', expiresAt: '2030-01-08T12:20:00.000Z' };
const SHARE: HostShare = { ...INFO, id: 's1', session: 'web', purpose: 'small: lint', reserveMb: 2048 };
const EMPTY: HostNow = { lock: { kind: 'free' }, shares: [] };

function waiterOf(session: string): LockWaiter {
  return { id: session, pid: 7, session, purpose: 'heavy: test', kit: KIT_VERSION, arrivedAt: '2030-01-08T09:58:00.000Z', expiresAt: '2030-01-08T11:00:00.000Z' };
}

function on(reason: WaitingOn['reason'], text: string): WaitingOn {
  return { reason, text, since: SINCE };
}

describe('liveWaitText', () => {
  it('names the holder, the waiter next in line and the steps sharing the host as they stand now', () => {
    const host: HostNow = { lock: { kind: 'held', info: INFO }, shares: [SHARE] };
    const texts = [
      liveWaitText(on('lock', 'the host lock'), [], host, TimeZone.UTC),
      liveWaitText(on('line', 'the line'), [waiterOf('bravo'), waiterOf('delta')], host, TimeZone.UTC),
      liveWaitText(on('draining', 'the steps sharing the host'), [], host, TimeZone.UTC),
    ];
    assert.deepEqual(texts, [
      'po (heavy: build) since 2030-01-08 09:50 UTC',
      'bravo (heavy: test), next in line, waiting since 2030-01-08 09:58 UTC; 2 ahead in line',
      '1 small step: web (small: lint) since 2030-01-08 09:50 UTC',
    ]);
  });

  it("keeps the ticket's own text when no one it waits for is there now, and for every other cause", () => {
    const host: HostNow = { lock: { kind: 'held', info: INFO }, shares: [SHARE] };
    const texts = [
      liveWaitText(on('lock', 'the host lock'), [], EMPTY, TimeZone.UTC),
      liveWaitText(on('lock', 'the host lock'), [], { lock: { kind: 'stale', info: INFO }, shares: [] }, TimeZone.UTC),
      liveWaitText(on('line', 'the line'), [], EMPTY, TimeZone.UTC),
      liveWaitText(on('draining', 'the steps sharing the host'), [], EMPTY, TimeZone.UTC),
      liveWaitText(on('heavyCap', 'the heavy cap of 2'), [waiterOf('bravo')], host, TimeZone.UTC),
    ];
    assert.deepEqual(texts, ['the host lock', 'the host lock', 'the line', 'the steps sharing the host', 'the heavy cap of 2; 1 ahead in line']);
  });

  it("puts the holder and the count of now in place of the ones an older teamrig's ticket wrote", () => {
    const lock = on('lock', 'gone (heavy: lint) since 2030-01-08 08:00 UTC; 4 ahead in line');
    const slot = on('shipSlot', 'the ship slot, held by beta; 3 ahead in line (1 arrived after this step)');
    const host: HostNow = { lock: { kind: 'held', info: INFO }, shares: [] };
    assert.deepEqual(
      [liveWaitText(lock, [waiterOf('bravo')], host, TimeZone.UTC), liveWaitText(slot, [], host, TimeZone.UTC)],
      ['po (heavy: build) since 2030-01-08 09:50 UTC; 1 ahead in line', 'the ship slot, held by beta'],
    );
  });
});
