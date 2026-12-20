import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { splitTrimNeed, treeNeedOf, type TeamTrimInput, type TrimSplit } from './week-trim-split.ts';

function teamOf(team: string, fields: Partial<TeamTrimInput> = {}): TeamTrimInput {
  return { team, forecastPct: 50, sharePct: 50, movablePct: 100, off: false, ...fields };
}

function quotas(split: TrimSplit): Record<string, number> {
  return Object.fromEntries(split.parts.map((part) => [part.team, Math.round(part.quotaPct * 1000) / 1000]));
}

describe('week trim split over a team tree', () => {
  it('asks the over-share teams in proportion to their overrun, the team inside its share nothing', () => {
    const split = splitTrimNeed(30, [
      teamOf('top', { forecastPct: 60, sharePct: 40 }),
      teamOf('ui', { forecastPct: 50, sharePct: 40 }),
      teamOf('docs', { forecastPct: 10, sharePct: 20 }),
    ]);
    assert.deepEqual(quotas(split), { top: 20, ui: 10, docs: 0 });
    assert.deepEqual(
      split.parts.map((part) => part.overrunPct),
      [20, 10, 0],
    );
    assert.equal(split.uncoveredPct, 0);
    assert.equal(split.fromOffPct, 0);
  });

  it('moves a capped team’s rest to the other over-share team first', () => {
    const split = splitTrimNeed(30, [
      teamOf('top', { forecastPct: 60, sharePct: 40, movablePct: 5 }),
      teamOf('ui', { forecastPct: 50, sharePct: 40, movablePct: 100 }),
      teamOf('docs', { forecastPct: 10, sharePct: 20 }),
    ]);
    assert.deepEqual(quotas(split), { top: 5, ui: 25, docs: 0 });
  });

  it('asks a team inside its share only for what the over-share teams cannot move', () => {
    const split = splitTrimNeed(30, [
      teamOf('top', { forecastPct: 60, sharePct: 40, movablePct: 10 }),
      teamOf('ui', { forecastPct: 50, sharePct: 40, movablePct: 5 }),
      teamOf('docs', { forecastPct: 10, sharePct: 20, movablePct: 40 }),
    ]);
    assert.deepEqual(quotas(split), { top: 10, ui: 5, docs: 15 });
    assert.equal(split.uncoveredPct, 0);
  });

  it('keeps an off team out and says how much of its part fell on the others', () => {
    const split = splitTrimNeed(30, [teamOf('top', { forecastPct: 60, sharePct: 40 }), teamOf('ui', { forecastPct: 50, sharePct: 40, off: true }), teamOf('docs', { forecastPct: 10, sharePct: 20 })]);
    assert.deepEqual(quotas(split), { top: 30, ui: 0, docs: 0 });
    assert.equal(split.fromOffPct, 10);
  });

  it('leaves what no team can move uncovered', () => {
    const split = splitTrimNeed(30, [teamOf('top', { forecastPct: 70, sharePct: 40, movablePct: 8 }), teamOf('ui', { forecastPct: 40, sharePct: 40, movablePct: 2 })]);
    assert.deepEqual(quotas(split), { top: 8, ui: 2 });
    assert.equal(split.uncoveredPct, 20);
  });

  it('asks nothing when the account is within its target', () => {
    const split = splitTrimNeed(-5, [teamOf('top', { forecastPct: 60, sharePct: 40 }), teamOf('ui', { forecastPct: 20, sharePct: 40 })]);
    assert.deepEqual(quotas(split), { top: 0, ui: 0 });
    assert.equal(split.uncoveredPct, 0);
    assert.equal(split.fromOffPct, 0);
  });

  it('asks the teams by their room when none is over its share', () => {
    const split = splitTrimNeed(10, [teamOf('top', { forecastPct: 30, sharePct: 40, movablePct: 15 }), teamOf('ui', { forecastPct: 20, sharePct: 40, movablePct: 5 })]);
    assert.deepEqual(quotas(split), { top: 7.5, ui: 2.5 });
    assert.equal(split.fromOffPct, 0);
    assert.equal(split.uncoveredPct, 0);
  });

  it('gives a lone team the whole need', () => {
    const split = splitTrimNeed(12, [teamOf('top', { forecastPct: 112, sharePct: 100 })]);
    assert.deepEqual(quotas(split), { top: 12 });
  });
});

describe('week trim need of a team tree', () => {
  it('is the teams’ forecasts less their shares, a team inside its share offsetting one over', () => {
    assert.equal(treeNeedOf([teamOf('top', { forecastPct: 60, sharePct: 40 }), teamOf('ui', { forecastPct: 30, sharePct: 40 })]), 10);
  });

  it('counts an off team’s overrun, which still lands on the account', () => {
    assert.equal(treeNeedOf([teamOf('top', { forecastPct: 45, sharePct: 40 }), teamOf('ui', { forecastPct: 50, sharePct: 40, off: true })]), 15);
  });

  it('is none when the tree is within its shares', () => {
    assert.equal(treeNeedOf([teamOf('top', { forecastPct: 30, sharePct: 40 })]), 0);
  });
});
