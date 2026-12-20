import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TeamWeekSummary } from '../budget/team-week-summary.ts';
import type { TrimForecast, WeekTrim } from '../register/week-trim.ts';
import { testTask } from '../testing/task.ts';
import { teamTrimInputOf, type TeamTrimFacts } from './week-trim-tree.ts';

const NOW = Date.UTC(2030, 0, 9);

function trimOf(forecast: TrimForecast, movedPcts: readonly number[] = []): WeekTrim {
  return {
    week: '2030-01-07',
    nextWeek: '2030-01-14',
    targetPct: 90,
    forecast,
    moves: movedPcts.map((pct, index) => ({ task: testTask({ id: `T${index + 1}` }), pct, estimated: false })),
    kept: [],
    afterPct: undefined,
    gapPct: 0,
  };
}

const READ: TrimForecast = { kind: 'read', usedPct: 50, plannedPct: 30, forecastPct: 80, typicalPct: undefined, typicalFrom: undefined, sized: 3, estimated: 0 };

function summaryOf(fields: Partial<TeamWeekSummary> = {}): TeamWeekSummary {
  return { account: 'acct', usedPct: 20, plannedPct: 35, accountUsedPct: 50, resetsAt: NOW + 86_400_000, start: NOW - 86_400_000, startPct: 0, at: NOW, limits: [], ...fields };
}

function factsOf(fields: Partial<TeamTrimFacts> = {}): TeamTrimFacts {
  return { team: 'ui', trimmed: trimOf(READ), unfloored: trimOf(READ, [4, 6]), summary: summaryOf(), account: 'acct', off: false, now: NOW, ...fields };
}

describe('a team’s input to the tree’s week trim', () => {
  it('forecasts its own use plus its planned work against its share, its movable work what the unfloored trim moves', () => {
    const read = teamTrimInputOf(factsOf({ off: true }));
    assert.equal(read.kind, 'counted');
    assert.deepEqual(read.kind === 'counted' ? read.input : undefined, { team: 'ui', forecastPct: 50, sharePct: 35, movablePct: 10, off: true });
  });

  it('is left out with no forecast', () => {
    assert.deepEqual(teamTrimInputOf(factsOf({ trimmed: trimOf({ kind: 'none', why: 'no-sizes', unsized: 2 }) })), { kind: 'left-out', team: 'ui', why: 'no-forecast' });
  });

  it('is left out with no week summary, or one of a week gone by', () => {
    assert.deepEqual(teamTrimInputOf(factsOf({ summary: undefined })), { kind: 'left-out', team: 'ui', why: 'no-summary' });
    assert.deepEqual(teamTrimInputOf(factsOf({ summary: summaryOf({ resetsAt: NOW }) })), { kind: 'left-out', team: 'ui', why: 'no-summary' });
  });

  it('is left out when its summary is of another account, in other percents', () => {
    assert.deepEqual(teamTrimInputOf(factsOf({ summary: summaryOf({ account: 'other' }) })), { kind: 'left-out', team: 'ui', why: 'other-account' });
  });
});
