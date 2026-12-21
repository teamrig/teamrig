import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import type { ReadForecast, WeekTrim } from './week-trim.ts';
import { openTrimCards, trimCardDay, trimCardGate, trimCardOf, trimCardTitle } from './week-trim-card.ts';

const FORECAST: ReadForecast = { kind: 'read', usedPct: 30, plannedPct: 85, forecastPct: 115, typicalPct: undefined, typicalFrom: undefined, sized: 3, estimated: 0 };

function trimOf(fields: Partial<WeekTrim> = {}): WeekTrim {
  return {
    week: '2030-01-07',
    nextWeek: '2030-01-14',
    targetPct: 99.5,
    forecast: FORECAST,
    moves: [{ task: testTask({ id: 'T3', title: 'Record the demo', priority: 2, owner: 'alpha' }), pct: 20, estimated: false }],
    kept: [],
    afterPct: 95,
    gapPct: 0,
    ...fields,
  };
}

function registerOf(tasks: readonly Partial<Task>[]): Map<string, Task> {
  return new Map(tasks.map((fields) => testTask(fields)).map((task) => [task.id, task]));
}

describe('trim card title', () => {
  it('carries the team day it was asked on, read back from the title', () => {
    assert.equal(trimCardDay({ title: trimCardTitle('2030-01-08') }), '2030-01-08');
  });

  it('reads no day from any other title', () => {
    assert.equal(trimCardDay({ title: 'Week trim of the guide' }), undefined);
    assert.equal(trimCardDay({ title: `${trimCardTitle('2030-01-08')} again` }), undefined);
  });
});

describe('openTrimCards', () => {
  it('finds only the lead\'s trim cards still waiting', () => {
    const title = trimCardTitle('2030-01-08');
    const tasks = registerOf([
      { id: 'T1', title, owner: 'lead', status: 'waiting' },
      { id: 'T2', title, owner: 'lead', status: 'done' },
      { id: 'T3', title, owner: 'alpha', status: 'waiting' },
      { id: 'T4', title: 'Ship the CLI', owner: 'lead', status: 'waiting' },
    ]);
    assert.deepEqual(openTrimCards(tasks, 'lead').map((task) => task.id), ['T1']);
  });
});

describe('trimCardGate', () => {
  it('takes the team\'s own spelling of the budget gate', () => {
    assert.equal(trimCardGate(['permissions', 'Budget']), 'Budget');
  });

  it('is undefined when the team names no budget gate', () => {
    assert.equal(trimCardGate(['permissions']), undefined);
  });
});

describe('trimCardOf', () => {
  it('asks to move the trim\'s tasks, naming each, the forecast before and after, and the default', () => {
    const text = trimCardOf('2030-01-08', trimOf(), FORECAST, { byDefault: 'apply', ownerOnly: false, gate: 'budget' });
    assert.equal(text.title, 'Week trim 2030-01-08: move planned tasks to next week?');
    assert.equal(
      text.description,
      [
        "The week of 2030-01-07 is forecast at 115% of the weekly limit (used 30% + planned 85%), over the week's target (99.5%).",
        'Moving 1 task(s) (20%) to the week of 2030-01-14 brings it to 95%:',
        '- T3 "Record the demo" (p2, 20%, owner alpha)',
      ].join('\n'),
    );
    assert.deepEqual(text.card, {
      question: "The week's forecast is 115%, over the week's target (99.5%). Move these 1 planned task(s) (20%) to next week?",
      options: ['Move all 1 (forecast 95%)', 'Keep all (forecast 115%)', 'Move some: name the ones to keep'],
      recommend: "1: it brings the planned work under the week's target (99.5%), and the lowest-priority tasks go first",
      byDefault: 'at the deadline the trim is applied: each task is checked again then, and one started or waited on since stays',
      gate: 'budget',
    });
  });

  it('says why it asks in auto mode, an estimate, a move along, a gap left, and a skip default', () => {
    const moves = [
      { task: testTask({ id: 'T4', title: 'Owner ask', priority: 2, owner: 'bravo' }), pct: 10, estimated: true },
      { task: testTask({ id: 'T5', title: 'Its follow-up', priority: 2, owner: 'bravo' }), pct: 5, estimated: false, with: 'T4' },
    ];
    const text = trimCardOf('2030-01-08', trimOf({ moves, afterPct: 100, gapPct: 0.5 }), FORECAST, { byDefault: 'skip', ownerOnly: true, gate: undefined });
    assert.match(text.description, /^The day start moved what it may on its own; these are tasks the owner ordered/m);
    assert.match(text.description, /^- T4 "Owner ask" \(p2, 10% estimated, owner bravo\)$/m);
    assert.match(text.description, /^- T5 "Its follow-up" \(p2, 5%, owner bravo, moves with T4\)$/m);
    assert.match(text.description, /^1 of them have no size and count the typical one\.$/m);
    assert.match(text.description, /^Not enough: 0\.5% stays over the week's target \(99\.5%\) after every task that may move\.$/m);
    assert.equal(text.card.byDefault, 'at the deadline nothing moves, and the card closes');
    assert.equal('gate' in text.card, false);
  });

  it("asks a tree's trim on one card, each team's moves under its name, a team with none left out", () => {
    const front = { task: testTask({ id: 'T9', title: 'Polish the login page', priority: 2, owner: 'front' }), pct: 10, estimated: true };
    const tree = {
      needPct: 35.5,
      uncoveredPct: 0.5,
      parts: [
        { team: 'app', quotaPct: 25.5, moves: trimOf().moves },
        { team: 'ops', quotaPct: 0, moves: [] },
        { team: 'web', quotaPct: 10, moves: [front] },
      ],
    };
    const text = trimCardOf('2030-01-08', trimOf(), FORECAST, { byDefault: 'apply', ownerOnly: false, gate: 'budget', tree });
    assert.equal(text.title, 'Week trim 2030-01-08: move planned tasks to next week?');
    assert.equal(
      text.description,
      [
        "The week of 2030-01-07: the teams of the tree together are 35.5% over their shares of the week's target (99.5%). Each team over its share moves its part, its own lowest-priority tasks first.",
        'Moving 2 task(s) (30%) to the week of 2030-01-14; each sub-team moves its own at its next day start:',
        'app (its part 25.5%):',
        '- T3 "Record the demo" (p2, 20%, owner alpha)',
        'web (its part 10%):',
        '- T9 "Polish the login page" (p2, 10% estimated, owner front)',
        '1 of them have no size and count the typical one.',
        'Not enough: 0.5% stays over after every task that may move.',
      ].join('\n'),
    );
    assert.deepEqual(text.card, {
      question: "The teams of the tree together plan 35.5% over their shares of the week's target (99.5%). Move these 2 planned task(s) (30%) to next week?",
      options: ['Move all 2 (saves 30%)', 'Keep all (stays 35.5% over)', 'Move some: name the ones to keep'],
      recommend: "1: it brings the tree's planned work under the week's target (99.5%), and each team's lowest-priority tasks go first",
      byDefault: 'at the deadline the trim is applied: each task is checked again then, and one started or waited on since stays',
      gate: 'budget',
    });
  });
});
