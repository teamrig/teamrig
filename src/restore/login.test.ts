import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MS_PER_DAY, MS_PER_MINUTE } from '../core/time.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import {
  applyLoginEvent,
  claimPage,
  decideLoginRetry,
  formatLoginMarker,
  LOGIN_MARKER_FORMAT,
  LOGIN_PROBE_STALE_MS,
  LOGIN_RETRY_GAP_MS,
  loginExpired,
  loginHoldsDayStart,
  loginLogLine,
  loginMarkerPath,
  loginPageText,
  loginRetryLine,
  parseLoginMarker,
  releasePage,
  STRANDED_KEEP_MS,
  type LoginChange,
  type LoginEvent,
  type LoginMarker,
  type LoginRetry,
} from './login.ts';

const TAB_A = '0123abcd-0000-4000-8000-00000000000a';
const TAB_B = '0123abcd-0000-4000-8000-00000000000b';
const TAB_C = '0123abcd-0000-4000-8000-00000000000c';
const EXPIRY = Date.parse('2030-01-08T00:02:00Z');

function failed(hostSession: string, at: number): LoginEvent {
  return { kind: 'auth-failed', hostSession, at };
}

function answered(hostSession: string, at: number): LoginEvent {
  return { kind: 'answered', hostSession, at };
}

/** The marker after `events`, from none; each must change it. */
function markerAfter(...events: readonly LoginEvent[]): LoginMarker {
  let marker: LoginMarker | undefined;
  for (const event of events) {
    marker = written(applyLoginEvent(marker, event)).marker;
  }
  assert.ok(marker !== undefined);
  return marker;
}

function written(change: LoginChange): Extract<LoginChange, { kind: 'write' }> {
  assert.equal(change.kind, 'write');
  return change;
}

describe('login marker', () => {
  it('sits beside the restore sessions folder of its kit home', () => {
    assert.equal(loginMarkerPath(join('/', 'kit')), join('/', 'kit', 'restore', 'login.json'));
  });

  it('starts an expiry at the first auth failure and strands its tab', () => {
    const change = written(applyLoginEvent(undefined, failed(TAB_A, EXPIRY)));
    assert.equal(change.note, 'expired');
    assert.deepEqual(change.marker, { expiredAt: EXPIRY, lastFailAt: EXPIRY, recoveredAt: undefined, stranded: new Map([[TAB_A, EXPIRY]]), pagedAt: undefined, probe: undefined, lastRetryAt: undefined, retried: new Map() });
    assert.equal(loginExpired(change.marker), true);
  });

  it("claims the owner's page once per expiry, and only while the login is expired", () => {
    const marker = markerAfter(failed(TAB_A, EXPIRY));
    const claimed = claimPage(marker, EXPIRY + 1);
    assert.ok(claimed !== undefined);
    assert.equal(claimed.pagedAt, EXPIRY + 1);
    assert.equal(claimPage(claimed, EXPIRY + 2), undefined, 'a second failure of the expiry pages no more');
    const stranded = written(applyLoginEvent(claimed, failed(TAB_B, EXPIRY + 3)));
    assert.equal(stranded.marker.pagedAt, EXPIRY + 1, 'one more tab stuck keeps the claim');
    const recovered = written(applyLoginEvent(stranded.marker, answered(TAB_A, EXPIRY + MS_PER_MINUTE)));
    assert.equal(claimPage(recovered.marker, EXPIRY + 2 * MS_PER_MINUTE), undefined, 'a working login pages no one');
    const again = written(applyLoginEvent(recovered.marker, failed(TAB_A, EXPIRY + MS_PER_DAY)));
    assert.deepEqual([again.note, again.marker.pagedAt], ['expired', undefined], 'a new expiry pages anew');
  });

  it('gives back only the claim a failed page made', () => {
    const claimed = claimPage(markerAfter(failed(TAB_A, EXPIRY)), EXPIRY);
    assert.ok(claimed !== undefined);
    assert.equal(releasePage(claimed, EXPIRY)?.pagedAt, undefined);
    assert.equal(releasePage(claimed, EXPIRY + 1), undefined, "another tab's claim stays");
    assert.equal(releasePage(markerAfter(failed(TAB_A, EXPIRY)), EXPIRY), undefined, 'no claim, nothing to give back');
  });

  it('pages the owner with the host name, the tab, the time on the team clock and what to do (#2494)', () => {
    assert.equal(loginPageText('app/alpha', '12:02 IST', 'Claude Code'), 'Claude Code login expired: app/alpha ended its turn on Login expired at 12:02 IST. Run /login in any tab; teamrig holds the day-start wakes and retries the stuck tabs once the login works.');
    assert.equal(loginPageText('app/alpha', '12:02 IST', 'Antigravity CLI'), 'Antigravity CLI login expired: app/alpha ended its turn on Login expired at 12:02 IST. Run /login in any tab; teamrig holds the day-start wakes and retries the stuck tabs once the login works.');
    assert.equal(loginPageText('app/alpha', '12:02 IST', 'Codex CLI'), 'Codex CLI login expired: app/alpha ended its turn on Login expired at 12:02 IST. Run /login in any tab; teamrig holds the day-start wakes and retries the stuck tabs once the login works.');
  });

  it('keeps one expiry for every failure until a good turn, its first and last failure times', () => {
    const marker = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY + MS_PER_MINUTE));
    const late = written(applyLoginEvent(marker, failed(TAB_C, EXPIRY - 1_000)));
    assert.equal(late.note, 'stranded', 'a failure the hooks report late joins the expiry');
    assert.deepEqual([late.marker.expiredAt, late.marker.lastFailAt, late.marker.stranded.size], [EXPIRY - 1_000, EXPIRY + MS_PER_MINUTE, 3]);
  });

  it('recovers at the first good turn end after the last failure, and frees only that tab', () => {
    const marker = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY + 1_000));
    const recovered = written(applyLoginEvent(marker, answered(TAB_A, EXPIRY + 6 * 60 * MS_PER_MINUTE)));
    assert.equal(recovered.note, 'recovered');
    assert.equal(recovered.marker.recoveredAt, EXPIRY + 6 * 60 * MS_PER_MINUTE);
    assert.deepEqual([...recovered.marker.stranded.keys()], [TAB_B], 'the other tab stays stuck until it is retried');
    assert.equal(loginExpired(recovered.marker), false);
  });

  it('takes no turn that ended before the last failure as a recovery, though it frees its own earlier failure', () => {
    const marker = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY + 2_000));
    const freed = written(applyLoginEvent(marker, answered(TAB_A, EXPIRY + 1_000)));
    assert.equal(freed.note, undefined);
    assert.deepEqual([freed.marker.recoveredAt, [...freed.marker.stranded.keys()]], [undefined, [TAB_B]]);
    assert.deepEqual(applyLoginEvent(marker, answered(TAB_C, EXPIRY + 1_000)), { kind: 'none' });
  });

  it('changes nothing at a good turn end with no marker, or with the login working and the tab not stuck', () => {
    assert.deepEqual(applyLoginEvent(undefined, answered(TAB_A, EXPIRY)), { kind: 'none' });
    const recovered = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY), answered(TAB_A, EXPIRY + MS_PER_MINUTE));
    assert.deepEqual(applyLoginEvent(recovered, answered(TAB_C, EXPIRY + 2 * MS_PER_MINUTE)), { kind: 'none' });
    assert.deepEqual(applyLoginEvent(recovered, answered(TAB_A, EXPIRY + 2 * MS_PER_MINUTE)), { kind: 'none' });
  });

  it('starts a new expiry at a failure after the recovery; one from before it only strands its tab', () => {
    const recoveredAt = EXPIRY + MS_PER_MINUTE;
    const recovered = markerAfter(failed(TAB_A, EXPIRY), answered(TAB_B, recoveredAt));
    const late = written(applyLoginEvent(recovered, failed(TAB_C, recoveredAt - 1)));
    assert.equal(late.note, 'stranded');
    assert.deepEqual([late.marker.expiredAt, late.marker.lastFailAt, late.marker.recoveredAt, late.marker.stranded.has(TAB_C)], [EXPIRY, recoveredAt - 1, recoveredAt, true]);
    const again = written(applyLoginEvent(late.marker, failed(TAB_B, recoveredAt + MS_PER_DAY)));
    assert.equal(again.note, 'expired');
    assert.deepEqual([again.marker.expiredAt, again.marker.lastFailAt, again.marker.recoveredAt], [recoveredAt + MS_PER_DAY, recoveredAt + MS_PER_DAY, undefined]);
    assert.deepEqual([...again.marker.stranded.keys()].sort(), [TAB_A, TAB_B, TAB_C], 'a tab stuck in the old expiry stays stuck');
  });

  it('forgets a tab stuck longer than the keep time at the next change', () => {
    const marker = markerAfter(failed(TAB_A, EXPIRY), answered(TAB_B, EXPIRY + 1_000));
    const pruned = written(applyLoginEvent(marker, answered(TAB_C, EXPIRY + STRANDED_KEEP_MS + 1)));
    assert.deepEqual([pruned.note, pruned.marker.stranded.size], [undefined, 0]);
    assert.deepEqual(applyLoginEvent(marker, answered(TAB_C, EXPIRY + STRANDED_KEEP_MS)), { kind: 'none' });
  });

  it('reads back what it writes, and no damaged or foreign marker', () => {
    const expired = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY + 1_000));
    const recovered = markerAfter(failed(TAB_A, EXPIRY), answered(TAB_A, EXPIRY + 1_000));
    const paged = claimPage(expired, EXPIRY + 2_000);
    assert.ok(paged !== undefined);
    for (const marker of [expired, recovered, paged]) {
      assert.deepEqual(parseLoginMarker(formatLoginMarker(marker)), marker);
    }
    assert.match(formatLoginMarker(expired), /"expiredAt": "2030-01-08T00:02:00.000Z"/);
    const good = { expiredAt: '2030-01-08T00:02:00Z', lastFailAt: '2030-01-08T00:02:00Z', stranded: {} };
    for (const damaged of ['not json', '[]', JSON.stringify({ ...good, expiredAt: 'soon' }), JSON.stringify({ ...good, recoveredAt: 7 }), JSON.stringify({ ...good, pagedAt: 'once' }), JSON.stringify({ ...good, stranded: { '../x': '2030-01-08T00:02:00Z' } }), JSON.stringify({ ...good, stranded: { [TAB_A]: 'later' } }), JSON.stringify({ ...good, stranded: [] })]) {
      assert.equal(parseLoginMarker(damaged), undefined, damaged);
    }
    assert.deepEqual(parseLoginMarker(JSON.stringify(good))?.stranded, new Map());
  });

  it('logs a new expiry, each more tab stuck, and the recovery, with how many tabs are stuck', () => {
    const marker = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY));
    assert.equal(loginLogLine('expired', 'app/alpha', marker), 'login: expired, app/alpha ended its turn on Login expired; 2 tab(s) stuck');
    assert.equal(loginLogLine('stranded', TAB_B, marker), `login: ${TAB_B} ended its turn on Login expired; 2 tab(s) stuck`);
    assert.equal(loginLogLine('recovered', 'app/alpha', marker), 'login: works again, app/alpha answered; 2 tab(s) stuck');
  });

  it('logs a retry with the sign it acts on', () => {
    assert.equal(loginRetryLine('app/alpha', 'recovered'), 'login: retried app/alpha, the login works again');
    assert.equal(loginRetryLine('app/alpha', 'probe'), 'login: retried app/alpha, which tests the renewed login');
  });
});

/** The marker a retry claims; fails the spec on any other verdict. */
function claimedBy(retry: LoginRetry): Extract<LoginRetry, { kind: 'retry' }> {
  assert.equal(retry.kind, 'retry');
  return retry;
}

describe('login retry', () => {
  const RENEWED = EXPIRY + 6 * 60 * MS_PER_MINUTE;
  const NOW = RENEWED + MS_PER_MINUTE;

  it('retries no tab that is not stuck, and holds a stuck one while nothing since the last failure says the login works', () => {
    const marker = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY + 1_000));
    assert.deepEqual(decideLoginRetry(undefined, TAB_A, NOW, RENEWED), { kind: 'none' }, 'no marker');
    assert.deepEqual(decideLoginRetry(marker, TAB_C, NOW, RENEWED), { kind: 'none' }, 'a tab not stuck');
    assert.deepEqual(decideLoginRetry(marker, TAB_A, NOW, undefined), { kind: 'stuck' }, 'no credentials file');
    assert.deepEqual(decideLoginRetry(marker, TAB_A, NOW, EXPIRY + 1_000), { kind: 'stuck' }, 'credentials from before the last failure');
  });

  it('lets one stuck tab test credentials renewed after the last failure, and holds the others for it', () => {
    const marker = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY + 1_000));
    const probe = claimedBy(decideLoginRetry(marker, TAB_A, NOW, RENEWED));
    assert.deepEqual([probe.why, probe.failAt], ['probe', EXPIRY]);
    assert.deepEqual([probe.marker.probe, probe.marker.lastRetryAt, probe.marker.retried], [{ tab: TAB_A, at: NOW }, NOW, new Map([[TAB_A, NOW]])]);
    assert.deepEqual(decideLoginRetry(probe.marker, TAB_B, NOW + 1_000, RENEWED), { kind: 'later', at: NOW + LOGIN_PROBE_STALE_MS });
    assert.deepEqual(decideLoginRetry(probe.marker, TAB_A, NOW + LOGIN_PROBE_STALE_MS, RENEWED), { kind: 'stuck' }, 'the probe tab tries these credentials once');
  });

  it('frees the probe slot when the probe has no result, and stops at a failed probe until the credentials change again', () => {
    const probed = claimedBy(decideLoginRetry(markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY)), TAB_A, NOW, RENEWED)).marker;
    const stale = claimedBy(decideLoginRetry(probed, TAB_B, NOW + LOGIN_PROBE_STALE_MS, RENEWED));
    assert.deepEqual([stale.why, stale.marker.probe], ['probe', { tab: TAB_B, at: NOW + LOGIN_PROBE_STALE_MS }]);
    const failedProbe = written(applyLoginEvent(probed, failed(TAB_A, NOW + 20_000))).marker;
    assert.deepEqual(decideLoginRetry(failedProbe, TAB_B, NOW + 30_000, RENEWED), { kind: 'stuck' }, 'the failure came after the change');
    const again = claimedBy(decideLoginRetry(failedProbe, TAB_B, NOW + 40_000, NOW + 35_000));
    assert.equal(again.why, 'probe', 'a newer change is tested again');
  });

  it('retries every stuck tab once after a good turn proves the login, one per retry gap', () => {
    const probed = claimedBy(decideLoginRetry(markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY), failed(TAB_C, EXPIRY)), TAB_A, NOW, RENEWED)).marker;
    const recovered = written(applyLoginEvent(probed, answered(TAB_A, NOW + 20_000)));
    assert.deepEqual([recovered.note, recovered.marker.probe, [...recovered.marker.retried.keys()]], ['recovered', undefined, []], 'the probe tab is free');
    assert.deepEqual(decideLoginRetry(recovered.marker, TAB_B, NOW + 25_000, undefined), { kind: 'later', at: NOW + LOGIN_RETRY_GAP_MS }, "the probe's retry spaces the next");
    const firstAt = NOW + LOGIN_RETRY_GAP_MS;
    const first = claimedBy(decideLoginRetry(recovered.marker, TAB_B, firstAt, undefined));
    assert.deepEqual([first.why, first.failAt], ['recovered', EXPIRY], 'a recovery needs no credentials file');
    assert.deepEqual(decideLoginRetry(first.marker, TAB_C, firstAt + 1_000, undefined), { kind: 'later', at: firstAt + LOGIN_RETRY_GAP_MS });
    assert.equal(claimedBy(decideLoginRetry(first.marker, TAB_C, firstAt + LOGIN_RETRY_GAP_MS, undefined)).why, 'recovered');
    assert.deepEqual(decideLoginRetry(first.marker, TAB_B, NOW + 10 * MS_PER_MINUTE, undefined), { kind: 'stuck' }, 'once per recovery');
  });

  it("drops a freed tab's retry, and carries the spacing and the retries of stuck tabs into a new expiry", () => {
    const recovered = markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY), answered(TAB_C, NOW));
    const retriedA = claimedBy(decideLoginRetry(recovered, TAB_A, NOW + 1_000, undefined)).marker;
    const retriedBoth = claimedBy(decideLoginRetry(retriedA, TAB_B, NOW + 1_000 + LOGIN_RETRY_GAP_MS, undefined)).marker;
    const freed = written(applyLoginEvent(retriedBoth, answered(TAB_A, NOW + MS_PER_MINUTE))).marker;
    assert.deepEqual([...freed.retried.keys()], [TAB_B]);
    const expired = written(applyLoginEvent(freed, failed(TAB_C, NOW + 2 * MS_PER_MINUTE)));
    assert.deepEqual([expired.note, expired.marker.probe, expired.marker.lastRetryAt, expired.marker.retried], ['expired', undefined, NOW + 1_000 + LOGIN_RETRY_GAP_MS, new Map([[TAB_B, NOW + 1_000 + LOGIN_RETRY_GAP_MS]])]);
  });

  it('holds the day start while the login is expired and its credentials have not changed since the last failure', () => {
    const expired = markerAfter(failed(TAB_A, EXPIRY));
    assert.equal(loginHoldsDayStart(undefined, undefined), false, 'no marker');
    assert.equal(loginHoldsDayStart(expired, undefined), true);
    assert.equal(loginHoldsDayStart(expired, EXPIRY), true, 'credentials from before the failure');
    assert.equal(loginHoldsDayStart(expired, RENEWED), false, 'a renewed login is tested by the day start');
    assert.equal(loginHoldsDayStart(markerAfter(failed(TAB_A, EXPIRY), answered(TAB_A, NOW)), undefined), false, 'the login works');
  });

  it('reads back a probe and retries it writes, a marker without them as none, and no damaged one', () => {
    const probed = claimedBy(decideLoginRetry(markerAfter(failed(TAB_A, EXPIRY), failed(TAB_B, EXPIRY)), TAB_A, NOW, RENEWED)).marker;
    assert.deepEqual(parseLoginMarker(formatLoginMarker(probed)), probed);
    const before = { expiredAt: '2030-01-08T00:02:00Z', lastFailAt: '2030-01-08T00:02:00Z', stranded: { [TAB_A]: '2030-01-08T00:02:00Z' } };
    assert.deepEqual(parseLoginMarker(JSON.stringify(before)), markerAfter(failed(TAB_A, EXPIRY)), 'a marker from before the retries');
    for (const damaged of [{ probe: { tab: TAB_A } }, { probe: { tab: '../x', at: '2030-01-08T00:02:00Z' } }, { probe: 'A' }, { lastRetryAt: 3 }, { retried: { [TAB_A]: 'once' } }, { retried: [] }]) {
      const text = JSON.stringify({ ...before, ...damaged });
      assert.equal(parseLoginMarker(text), undefined, text);
    }
  });
});

describe('login marker: the file format', () => {
  const FULL: LoginMarker = {
    expiredAt: EXPIRY,
    lastFailAt: EXPIRY + 1_000,
    recoveredAt: EXPIRY + 2_000,
    stranded: new Map([[TAB_A, EXPIRY]]),
    pagedAt: EXPIRY,
    probe: { tab: TAB_A, at: EXPIRY + 500 },
    lastRetryAt: EXPIRY + 500,
    retried: new Map([[TAB_A, EXPIRY + 500]]),
  };

  it('writes every field of its format with the format number, and reads it back', () => {
    const written: Readonly<Record<number, readonly string[]>> = { 1: ['expiredAt', 'lastFailAt', 'lastRetryAt', 'pagedAt', 'probe.at', 'probe.tab', 'recoveredAt', 'retried.*', 'stranded.*', 'v'] };
    assert.deepEqual(fieldPaths(JSON.parse(formatLoginMarker(FULL)), new Set(['stranded', 'retried'])), written[LOGIN_MARKER_FORMAT]);
    assert.deepEqual(parseLoginMarker(formatLoginMarker(FULL)), FULL);
  });

  it('reads format 0 and its own format, and a newer or broken format number as no marker', () => {
    const text = formatLoginMarker(FULL);
    const newer = text.replace(`"v": ${LOGIN_MARKER_FORMAT}`, `"v": ${LOGIN_MARKER_FORMAT + 1}`);
    assert.notEqual(newer, text, 'the file carries its format number');
    assert.equal(parseLoginMarker(newer), undefined, 'a newer teamrig wrote it');
    const before = { expiredAt: '2030-01-08T00:02:00Z', lastFailAt: '2030-01-08T00:02:00Z', stranded: {} };
    assert.deepEqual([0, LOGIN_MARKER_FORMAT].map((v) => parseLoginMarker(JSON.stringify({ ...before, v }))?.expiredAt), [EXPIRY, EXPIRY]);
    for (const v of [-1, 1.5, 'one']) {
      assert.equal(parseLoginMarker(JSON.stringify({ ...before, v })), undefined, String(v));
    }
  });
});
