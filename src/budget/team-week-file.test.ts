import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { WeekWindow } from './pace.ts';
import type { BudgetSplit } from './parts.ts';
import { emptyPatterns } from './patterns.ts';
import { EMPTY_USAGE, type UsageState } from './store.ts';
import { keepTeamWeek, mayWeekStopHold, readTeamWeek, teamWeekSummaryOf, type TeamWeekInput } from './team-week-file.ts';
import { formatTeamWeek, parseTeamWeek, TEAM_WEEK_FORMAT } from './team-week-summary.ts';

const WINDOW: WeekWindow = { start: Date.parse('2030-01-07T01:00:00Z'), startPct: 0, reset: Date.parse('2030-01-14T01:00:00Z'), paceEnd: Date.parse('2030-01-13T21:00:00Z') };
const NOW = Date.parse('2030-01-08T10:00:00Z');
const PATH = '/kit/teams/app/state/usage/team.week.json';

/** A team's split, its sessions at the default share with no queued work. */
function splitOf(team: string, ids: readonly string[]): BudgetSplit {
  return { team, ids, sessions: {}, leads: {}, work: new Map(), asks: new Map(), lifted: new Map(), liftedGroups: new Map(), crossLifted: new Map(), pausable: new Set(), funded: new Map() };
}

/** A usage store with `w` W on each day. */
function used(byDay: Readonly<Record<string, number>>): UsageState {
  return { ...EMPTY_USAGE, byDay: Object.fromEntries(Object.entries(byDay).map(([day, w]) => [day, { w, calls: 1, patterns: emptyPatterns() }])) };
}

/** The app team alone on the account at 10M W per percent, the account 30% used: lead 50M W today, alpha 100M W yesterday. */
function input(extra: Partial<TeamWeekInput> = {}): TeamWeekInput {
  return {
    account: 'work',
    window: WINDOW,
    usedPct: 30,
    stopUsedPct: 30.4,
    wPerPct: 10_000_000,
    targetPct: 99.5,
    homePartPct: 100,
    states: [used({ '2030-01-08': 50_000_000 }), used({ '2030-01-07': 100_000_000 })],
    teams: { split: splitOf('app', ['lead', 'alpha', 'bravo']), others: [] },
    limits: [],
    now: NOW,
    ...extra,
  };
}

describe('teamWeekSummaryOf', () => {
  it("reads the team's W since the week began at its own rate, and plans it all the account has left alone on it, naming the account", () => {
    assert.deepEqual(teamWeekSummaryOf(input()), { account: 'work', usedPct: 15, plannedPct: 84.5, accountUsedPct: 30, stopUsedPct: 30.4, resetsAt: WINDOW.reset, start: WINDOW.start, startPct: 0, at: NOW, limits: [] });
  });

  it("names where the week's use counts from, a reset inside the week when there was one (T2082)", () => {
    const start = NOW - 3_600_000;
    assert.equal(teamWeekSummaryOf(input({ window: { ...WINDOW, start } }))?.start, start);
  });

  it("names the use a reset inside the week left, where the status line's pace line starts, to hundredths (T4885)", () => {
    assert.equal(teamWeekSummaryOf(input({ window: { ...WINDOW, start: NOW - 3_600_000, startPct: 41.234 } }))?.startPct, 41.23);
  });

  it("carries the account's stretches at its usage limit (T2050)", () => {
    const limits = [{ start: WINDOW.start - 3_600_000, end: WINDOW.start }];
    assert.deepEqual(teamWeekSummaryOf(input({ limits }))?.limits, limits);
  });

  it("plans the team only its part of what is left beside another team on the account, by the sessions' weights", () => {
    const summary = teamWeekSummaryOf(input({ targetPct: 98, teams: { split: splitOf('app', ['lead', 'alpha', 'bravo']), others: [splitOf('web', ['lead'])] } }));
    assert.equal(summary?.usedPct, 15);
    assert.equal(summary?.plannedPct, 15 + 51, "three sessions of four on the account: three quarters of the 68% left");
  });

  it("plans the team only this home's fixed part of what the account has left (T5468)", () => {
    const summary = teamWeekSummaryOf(input({ targetPct: 98, homePartPct: 50 }));
    assert.equal(summary?.usedPct, 15);
    assert.equal(summary?.plannedPct, 15 + 34, "half of the 68% left");
  });

  it('counts no W from before the week began', () => {
    const summary = teamWeekSummaryOf(input({ states: [used({ '2030-01-06': 900_000_000, '2030-01-08': 50_000_000 })] }));
    assert.equal(summary?.usedPct, 5);
  });

  it('plans no more than the team used once the account is past its target', () => {
    const summary = teamWeekSummaryOf(input({ usedPct: 99.9 }));
    assert.equal(summary?.plannedPct, summary?.usedPct);
  });

  it('rounds the percents to hundredths and the time down to the minute', () => {
    const summary = teamWeekSummaryOf(input({ usedPct: 30.123_45, stopUsedPct: 30.456_78, wPerPct: 3_000_000, now: NOW + 59_999 }));
    assert.deepEqual(summary, { account: 'work', usedPct: 50, plannedPct: 119.38, accountUsedPct: 30.12, stopUsedPct: 30.46, resetsAt: WINDOW.reset, start: WINDOW.start, startPct: 0, at: NOW, limits: [] });
  });

  it('reads nothing while the week, its use or the rate is unknown', () => {
    assert.equal(teamWeekSummaryOf(input({ window: undefined })), undefined);
    assert.equal(teamWeekSummaryOf(input({ usedPct: undefined })), undefined);
    assert.equal(teamWeekSummaryOf(input({ wPerPct: undefined })), undefined);
    assert.equal(teamWeekSummaryOf(input({ wPerPct: 0 })), undefined);
  });
});

describe('readTeamWeek', () => {
  const summary = { account: 'work', usedPct: 15, plannedPct: 84.5, accountUsedPct: 30, resetsAt: WINDOW.reset, start: WINDOW.start, startPct: 0, at: NOW, limits: [] };

  it('reads the summary a hook kept (T2082)', async () => {
    const files = new MemoryFiles();
    await keepTeamWeek(files, PATH, summary);
    assert.deepEqual(await readTeamWeek(files, PATH), summary);
    await keepTeamWeek(files, PATH, { ...summary, stopUsedPct: 30.4 });
    assert.equal((await readTeamWeek(files, PATH))?.stopUsedPct, 30.4, "with the stop's use (T6258)");
  });

  it('reads nothing with no file or a damaged one (T2082)', async () => {
    const files = new MemoryFiles();
    assert.equal(await readTeamWeek(files, PATH), undefined);
    await files.write(PATH, '{"v":3,"usedP');
    assert.equal(await readTeamWeek(files, PATH), undefined);
  });
});

describe('mayWeekStopHold', () => {
  const summary = { account: 'work', usedPct: 15, plannedPct: 84.5, accountUsedPct: 99.5, resetsAt: WINDOW.reset, start: WINDOW.start, startPct: 0, at: NOW, limits: [] };

  it("says the week's stop may hold from the stop line on, before the kept reset only (T5393)", async () => {
    const files = new MemoryFiles();
    await keepTeamWeek(files, PATH, summary);
    assert.equal(await mayWeekStopHold(files, PATH, 99.5, NOW), true);
    assert.equal(await mayWeekStopHold(files, PATH, 99.6, NOW), false);
    assert.equal(await mayWeekStopHold(files, PATH, 99.5, WINDOW.reset), false, 'the reset ended the week the summary read');
    await keepTeamWeek(files, PATH, { ...summary, accountUsedPct: 30 });
    assert.equal(await mayWeekStopHold(files, PATH, 99.5, NOW), false);
  });

  it("reads the use as the stop reads it, inside the status line's whole percent (T6258)", async () => {
    const files = new MemoryFiles();
    await keepTeamWeek(files, PATH, { ...summary, accountUsedPct: 99, stopUsedPct: 99.6 });
    assert.equal(await mayWeekStopHold(files, PATH, 99.5, NOW), true, 'the status line shows 99, the use is past the line');
    await keepTeamWeek(files, PATH, { ...summary, accountUsedPct: 99, stopUsedPct: 99.2 });
    assert.equal(await mayWeekStopHold(files, PATH, 99.5, NOW), false);
  });

  it("reads a summary written before the stop's use at the account's use (T6258)", async () => {
    const files = new MemoryFiles();
    const { stopUsedPct: _stop, ...older } = { ...summary, stopUsedPct: 99.6 };
    await files.write(PATH, JSON.stringify({ v: TEAM_WEEK_FORMAT, ...older }));
    assert.equal((await readTeamWeek(files, PATH))?.stopUsedPct, undefined);
    assert.equal(await mayWeekStopHold(files, PATH, 99.5, NOW), true, 'its 99.5% is at the line');
  });

  it('cannot tell with no summary, so the full reading decides (T5393)', async () => {
    assert.equal(await mayWeekStopHold(new MemoryFiles(), PATH, 99.5, NOW), true);
  });
});

describe('keepTeamWeek', () => {
  const summary = { account: 'work', usedPct: 15, plannedPct: 84.5, accountUsedPct: 30, resetsAt: WINDOW.reset, start: WINDOW.start, startPct: 0, at: NOW, limits: [] };

  it('writes the summary, and again only when it changes', async () => {
    const files = new MemoryFiles();
    assert.equal(await keepTeamWeek(files, PATH, summary), true);
    assert.deepEqual(parseTeamWeek((await files.read(PATH)) ?? ''), summary);
    assert.equal(await keepTeamWeek(files, PATH, summary), false, 'the same summary is not written again');
    assert.equal(await keepTeamWeek(files, PATH, { ...summary, usedPct: 15.01 }), true);
    assert.equal(parseTeamWeek((await files.read(PATH)) ?? '')?.usedPct, 15.01);
  });

  it('replaces a damaged summary', async () => {
    const files = new MemoryFiles();
    await files.write(PATH, '{"v":1,"usedP');
    assert.equal(await keepTeamWeek(files, PATH, summary), true);
    assert.equal(await files.read(PATH), formatTeamWeek(summary));
  });

  it('replaces a format 1 summary, which names no account, with one that names it (T1777)', async () => {
    const files = new MemoryFiles();
    const { account: _named, limits: _spans, start: _start, ...unnamed } = summary;
    await files.write(PATH, JSON.stringify({ v: 1, ...unnamed }));
    assert.equal(await keepTeamWeek(files, PATH, summary), true);
    assert.deepEqual(parseTeamWeek((await files.read(PATH)) ?? ''), summary);
  });

  it('leaves a summary a newer teamrig wrote, past TEAM_WEEK_FORMAT, as it is, without failing', async () => {
    const files = new MemoryFiles();
    const newer = JSON.stringify({ v: TEAM_WEEK_FORMAT + 1, usedPct: 1 });
    await files.write(PATH, newer);
    assert.equal(await keepTeamWeek(files, PATH, summary), false);
    assert.equal(await files.read(PATH), newer);
  });
});
