import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Roster } from '../config/roster.ts';
import { TimeZone } from '../core/zone.ts';
import type { SessionLogRecord } from '../sessions/log.ts';
import type { SessionRecord } from '../sessions/record.ts';
import { OTHER_STEPS, shippedSteps } from '../testing/shipped-steps.ts';
import type { RunningProgram } from '../ports/host/index.ts';
import { FIRST_HOOK_MS, hooklessReopenLine, hooklessReopensOf, missedStartOf, runningReopensOf, type HooklessReopen, type RunningReopen } from './hookless-reopen.ts';

const STEPS = shippedSteps();
const ROSTER = new Roster({ sessions: ['lead', 'alpha', 'bravo'], names: { alpha: 'api' }, roles: { lead: 'lead' } }, 'app');
const CLOSED_AT = '2030-01-08T09:00:00.000Z';
const REOPENED_AT = '2030-01-08T10:00:00.000Z';
const REOPEN = Date.parse(REOPENED_AT);
const CLOSE_ALPHA: SessionLogRecord = { kind: 'close', session: 'alpha', by: 'idle-pass', at: CLOSED_AT, hostSession: 'c-alpha', idleMinutes: 75, freedMb: 1300 };
const REOPEN_ALPHA: SessionLogRecord = { kind: 'reopen', session: 'alpha', at: REOPENED_AT, resumed: 'c-alpha' };
const LOG: readonly SessionLogRecord[] = [CLOSE_ALPHA, REOPEN_ALPHA];

function started(at: string): SessionRecord {
  return { claudePid: 8100, hostSession: 'c-alpha', at };
}

function startsOf(alpha: SessionRecord | undefined): Map<string, SessionRecord | undefined> {
  return new Map([['alpha', alpha]]);
}

describe('hooklessReopensOf', () => {
  it('names a reopen FIRST_HOOK_MS old whose start record is missing or from before its close', () => {
    const hookless = [{ id: 'alpha', at: REOPEN, resumed: 'c-alpha' }];
    assert.deepEqual(hooklessReopensOf(LOG, startsOf(undefined), ROSTER.ids, REOPEN + FIRST_HOOK_MS), hookless);
    assert.deepEqual(hooklessReopensOf(LOG, startsOf(started('2030-01-08T08:00:00.000Z')), ROSTER.ids, REOPEN + FIRST_HOOK_MS), hookless);
    assert.deepEqual(hooklessReopensOf(LOG, startsOf(started(CLOSED_AT)), ROSTER.ids, REOPEN + FIRST_HOOK_MS), hookless, 'no newer than the close');
  });

  it('names none under FIRST_HOOK_MS, or with the clock gone back', () => {
    assert.deepEqual(hooklessReopensOf(LOG, startsOf(undefined), ROSTER.ids, REOPEN + FIRST_HOOK_MS - 1), []);
    assert.deepEqual(hooklessReopensOf(LOG, startsOf(undefined), ROSTER.ids, REOPEN - 1), []);
  });

  it('names none whose tab started a hook after the close, one before the reopen was logged too', () => {
    assert.deepEqual(hooklessReopensOf(LOG, startsOf(started('2030-01-08T09:59:58.000Z')), ROSTER.ids, REOPEN + FIRST_HOOK_MS), []);
    assert.deepEqual(hooklessReopensOf(LOG, startsOf(started('2030-01-08T10:01:00.000Z')), ROSTER.ids, REOPEN + FIRST_HOOK_MS), []);
  });

  it('names none whose newest record is a close, nor one never closed or off the roster', () => {
    const closedAgain: SessionLogRecord = { ...CLOSE_ALPHA, at: '2030-01-08T10:30:00.000Z' };
    const now = REOPEN + 60 * 60_000;
    assert.deepEqual(hooklessReopensOf([...LOG, closedAgain], startsOf(undefined), ROSTER.ids, now), []);
    assert.deepEqual(hooklessReopensOf([], startsOf(undefined), ROSTER.ids, now), []);
    assert.deepEqual(hooklessReopensOf(LOG, startsOf(undefined), ['lead', 'bravo'], now), []);
  });

  it("measures from the reopen's own time when no close comes before it", () => {
    const now = REOPEN + FIRST_HOOK_MS;
    assert.deepEqual(hooklessReopensOf([REOPEN_ALPHA], startsOf(started('2030-01-08T09:30:00.000Z')), ROSTER.ids, now), [{ id: 'alpha', at: REOPEN, resumed: 'c-alpha' }]);
    assert.deepEqual(hooklessReopensOf([REOPEN_ALPHA], startsOf(started('2030-01-08T10:00:01.000Z')), ROSTER.ids, now), []);
  });
});

describe('missedStartOf (T7644)', () => {
  it('names a reopen at any age whose start record is missing or no newer than its close', () => {
    const missed = { id: 'alpha', at: REOPEN, resumed: 'c-alpha' };
    assert.deepEqual(missedStartOf(LOG, undefined, 'alpha'), missed);
    assert.deepEqual(missedStartOf(LOG, started(CLOSED_AT), 'alpha'), missed);
    assert.deepEqual(missedStartOf([{ kind: 'reopen', session: 'alpha', at: REOPENED_AT }], undefined, 'alpha'), { ...missed, resumed: undefined }, 'a fresh reopen');
  });

  it('names none whose tab recorded a start after the close, whose newest record is a close, or with no record of it', () => {
    assert.equal(missedStartOf(LOG, started('2030-01-08T09:59:58.000Z'), 'alpha'), undefined);
    assert.equal(missedStartOf([...LOG, { ...CLOSE_ALPHA, at: '2030-01-08T10:30:00.000Z' }], undefined, 'alpha'), undefined);
    assert.equal(missedStartOf(LOG, undefined, 'bravo'), undefined);
  });
});

describe('hooklessReopenLine', () => {
  const NAMED: RunningReopen = { id: 'alpha', at: REOPEN, resumed: 'c-alpha', seen: 'named' };
  const FRESH_BRAVO: RunningReopen = { id: 'bravo', at: REOPEN, resumed: undefined, seen: 'fresh' };

  it('asks a resumed tab to resume again in its terminal, and a fresh one to open again', () => {
    const now = REOPEN + 7 * 60_000 + 59_000;
    assert.equal(
      hooklessReopenLine(NAMED, 'alpha', ROSTER, STEPS, TimeZone.UTC, now),
      'HOOKLESS api (session alpha): reopened 01-08 10:00 UTC, and no teamrig hook has started in its tab in the 7 min since, so it gets no inbox, guards or tab status: /exit that tab and run claude --resume c-alpha in its terminal',
    );
    assert.match(
      hooklessReopenLine(FRESH_BRAVO, 'bravo', ROSTER, STEPS, TimeZone.UTC, now),
      /^HOOKLESS app-bravo \(session bravo\): .*: teamrig cannot tell whether that tab still runs \(it opened fresh, so no process names it\): if it does, \/exit it and run teamrig open bravo; if no tab of it is open, run teamrig open bravo$/,
    );
  });

  it("asks for the exit and resume in the host's own words", () => {
    const now = REOPEN + 6 * 60_000;
    assert.match(hooklessReopenLine(NAMED, 'alpha', ROSTER, OTHER_STEPS, TimeZone.UTC, now), /: :quit that tab and run other --continue c-alpha in its terminal$/);
    assert.match(hooklessReopenLine(FRESH_BRAVO, 'bravo', ROSTER, OTHER_STEPS, TimeZone.UTC, now), /: if it does, :quit it and run teamrig open bravo; if no tab of it is open, run teamrig open bravo$/);
  });

  it("names the session by its address for a reader on a team above, which open takes there too (T1143)", () => {
    const now = REOPEN + 6 * 60_000;
    assert.match(
      hooklessReopenLine({ id: 'lead', at: REOPEN, resumed: undefined, seen: 'fresh' }, 'app/lead', ROSTER, STEPS, TimeZone.UTC, now),
      /^HOOKLESS app-lead \(session app\/lead\): .*: if it does, \/exit it and run teamrig open app\/lead; if no tab of it is open, run teamrig open app\/lead$/,
    );
  });

  it('names both routes, and why, when nothing proves a resumed tab still runs (T6979)', () => {
    const now = REOPEN + 6 * 60_000;
    for (const [seen, why] of [['hidden', "a session process's command line is hidden from this user"], ['unlisted', "the host's processes could not be listed"]] as const) {
      assert.match(
        hooklessReopenLine({ ...NAMED, seen }, 'alpha', ROSTER, STEPS, TimeZone.UTC, now),
        new RegExp(`: teamrig cannot tell whether that tab still runs \\(${why}\\): if it does, /exit it and run claude --resume c-alpha in its terminal; if no tab of it is open, run teamrig open alpha$`),
        seen,
      );
    }
  });
});

describe('runningReopensOf (T6038)', () => {
  const RESUMED: HooklessReopen = { id: 'alpha', at: REOPEN, resumed: 'c-alpha' };
  const FRESH: HooklessReopen = { id: 'bravo', at: REOPEN, resumed: undefined };
  const isSession = (process: RunningProgram): boolean => process.name === 'claude.exe';
  const claude = (commandLine: string): RunningProgram => ({ name: 'claude.exe', commandLine });

  it('drops a resumed reopen no session process names any more: its tab ended, so there is no tab to exit', () => {
    assert.deepEqual(runningReopensOf([RESUMED], [], isSession), []);
    assert.deepEqual(runningReopensOf([RESUMED], [claude('claude --resume c-other')], isSession), [], 'another session');
    assert.deepEqual(runningReopensOf([RESUMED], [claude('claude --resume c-alpha-2')], isSession), [], 'an id that only starts with it');
    assert.deepEqual(runningReopensOf([RESUMED], [{ name: 'node.exe', commandLine: 'node tail c-alpha' }], isSession), [], 'a process that is no session');
  });

  it('keeps a resumed reopen a session process still names, a flag value and a fork of it included', () => {
    for (const line of ['claude --resume c-alpha', 'claude --resume=c-alpha', 'claude\0-r\0c-alpha', 'claude --resume c-alpha --fork-session']) {
      assert.deepEqual(runningReopensOf([RESUMED], [claude(line)], isSession), [{ ...RESUMED, seen: 'named' }], line);
    }
  });

  it('keeps what it cannot rule out: an unlisted host, a fresh open, and a session process whose command line is hidden', () => {
    assert.deepEqual(runningReopensOf([RESUMED, FRESH], undefined, isSession), [{ ...RESUMED, seen: 'unlisted' }, { ...FRESH, seen: 'unlisted' }], 'unlisted');
    assert.deepEqual(runningReopensOf([RESUMED, FRESH], [], isSession), [{ ...FRESH, seen: 'fresh' }], 'a fresh open has no id to look for');
    assert.deepEqual(runningReopensOf([RESUMED], [claude('')], isSession), [{ ...RESUMED, seen: 'hidden' }], 'hidden command line');
    assert.deepEqual(runningReopensOf([RESUMED], [claude(''), claude('claude --resume c-alpha')], isSession), [{ ...RESUMED, seen: 'named' }], 'named beside a hidden one: proven');
  });
});
