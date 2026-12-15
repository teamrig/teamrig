import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TimeZone } from '../core/zone.ts';
import type { Task } from '../register/fold.ts';
import { NO_TASKS_ELSEWHERE } from '../register/tree.ts';
import { waitContext } from '../register/waits.ts';
import { testConfig } from '../testing/config.ts';
import { testTask } from '../testing/task.ts';
import { startableUnderGate, startsNow, type StartGate } from './start-gate.ts';

const { priorities: focus, register } = testConfig();
const OPEN: StartGate = { focus, ownerSource: register.ownerSource, spentClasses: new Set(), goals: undefined };
const NONE_WAITED_ON: ReadonlySet<string> = new Set();
const CONTEXT = waitContext(new Map(), new Date('2030-01-08T10:00:00.000Z'), TimeZone.UTC, NO_TASKS_ELSEWHERE);

function tasksOf(...tasks: Task[]): ReadonlyMap<string, Task> {
  return new Map(tasks.map((task) => [task.id, task]));
}

describe('startsNow', () => {
  it('lets open work start with no hold', () => {
    const task = testTask({ workClass: 'Improvements' });
    assert.equal(startsNow(task, tasksOf(task), CONTEXT, OPEN, NONE_WAITED_ON), true);
  });

  it('holds work of a class past its share under the fixed policy, but not Roadmap work or an owner order', () => {
    const spent: StartGate = { ...OPEN, focus: { ...focus, allocationPolicy: 'fixed' }, spentClasses: new Set(['Improvements']) };
    const improvement = testTask({ workClass: 'Improvements' });
    assert.equal(startsNow(improvement, tasksOf(improvement), CONTEXT, spent, NONE_WAITED_ON), false);
    const roadmap = testTask({ workClass: focus.roadmapClass });
    assert.equal(startsNow(roadmap, tasksOf(roadmap), CONTEXT, spent, NONE_WAITED_ON), true);
    const ordered = testTask({ workClass: 'Improvements', source: register.ownerSource });
    assert.equal(startsNow(ordered, tasksOf(ordered), CONTEXT, spent, NONE_WAITED_ON), true);
  });

  it('lets work of a spent class borrow the share under work-conserving, the default, only while its owner holds no work under its share (#2769)', () => {
    const spent: StartGate = { ...OPEN, spentClasses: new Set(['Improvements']) };
    const improvement = testTask({ id: 'T4', workClass: 'Improvements' });
    assert.equal(startsNow(improvement, tasksOf(improvement), CONTEXT, spent, NONE_WAITED_ON), true);
    const upkeep = testTask({ id: 'T5', workClass: focus.maintenanceClass });
    assert.equal(startsNow(improvement, tasksOf(upkeep, improvement), CONTEXT, spent, NONE_WAITED_ON), false, 'Maintenance work under its share comes first');
  });

  it("holds other work behind its owner's Roadmap work that can move", () => {
    const roadmap = testTask({ id: 'T5', workClass: focus.roadmapClass });
    const improvement = testTask({ id: 'T4', workClass: 'Improvements' });
    assert.equal(startsNow(improvement, tasksOf(roadmap, improvement), CONTEXT, OPEN, NONE_WAITED_ON), false);
  });

  it("lets near-term prep of a ranked goal's open slice start past a spent share, once the goal records were read", () => {
    const prep = testTask({ workClass: 'Improvements', prepares: { goal: 'G', slice: 2 } });
    const spent: StartGate = { ...OPEN, focus: { ...focus, allocationPolicy: 'fixed' }, spentClasses: new Set(['Improvements']) };
    assert.equal(startsNow(prep, tasksOf(prep), CONTEXT, spent, NONE_WAITED_ON), false, 'no goal records read: the marker counts for nothing');
    const goals = new Map([['G', { parent: null, rank: 1, slice: 2 }]]);
    assert.equal(startsNow(prep, tasksOf(prep), CONTEXT, { ...spent, goals }, NONE_WAITED_ON), true);
  });

  it('holds nothing while the rule is off', () => {
    const off: StartGate = { ...OPEN, focus: { ...focus, startHold: { ...focus.startHold, mode: 'off' } }, spentClasses: new Set(['Improvements']) };
    const improvement = testTask({ workClass: 'Improvements' });
    assert.equal(startsNow(improvement, tasksOf(improvement), CONTEXT, off, NONE_WAITED_ON), true);
  });

  it('lets a task another session waits on start past its spent share under either policy, as set does (T6455)', () => {
    const improvement = testTask({ id: 'T4', workClass: 'Improvements' });
    const upkeep = testTask({ id: 'T5', workClass: focus.maintenanceClass });
    const waitedOn: ReadonlySet<string> = new Set(['T4']);
    const fixed: StartGate = { ...OPEN, focus: { ...focus, allocationPolicy: 'fixed' }, spentClasses: new Set(['Improvements']) };
    assert.equal(startsNow(improvement, tasksOf(improvement), CONTEXT, fixed, NONE_WAITED_ON), false);
    assert.equal(startsNow(improvement, tasksOf(improvement), CONTEXT, fixed, waitedOn), true);
    const conserving: StartGate = { ...OPEN, spentClasses: new Set(['Improvements']) };
    assert.equal(startsNow(improvement, tasksOf(upkeep, improvement), CONTEXT, conserving, NONE_WAITED_ON), false);
    assert.equal(startsNow(improvement, tasksOf(upkeep, improvement), CONTEXT, conserving, waitedOn), true);
  });
});

describe('startableUnderGate', () => {
  const NOW = Date.parse('2030-01-08T10:00:00.000Z');
  const fixed: StartGate = { ...OPEN, focus: { ...focus, allocationPolicy: 'fixed' }, spentClasses: new Set(['Improvements']) };

  it('keeps, in their order, only the tasks the WIP rule lets start now (T6549)', () => {
    const upkeep = testTask({ id: 'T5', workClass: focus.maintenanceClass });
    const improvement = testTask({ id: 'T4', workClass: 'Improvements' });
    const roadmap = testTask({ id: 'T6', workClass: focus.roadmapClass });
    const tasks = tasksOf(upkeep, improvement, roadmap);
    const kept = startableUnderGate([roadmap, improvement, upkeep], tasks, NO_TASKS_ELSEWHERE, NOW, TimeZone.UTC, fixed);
    assert.deepEqual(kept.map((task) => task.id), ['T6', 'T5']);
    assert.deepEqual(startableUnderGate([improvement], tasksOf(improvement), NO_TASKS_ELSEWHERE, NOW, TimeZone.UTC, OPEN).map((task) => task.id), ['T4'], 'no class spent: nothing held');
  });

  it('keeps a task another session waits on past its spent share (T6455)', () => {
    const improvement = testTask({ id: 'T4', workClass: 'Improvements', owner: 'alpha' });
    const asker = testTask({ id: 'T7', owner: 'bravo', status: 'waiting', waits: [{ kind: 'task', id: 'T4' }] });
    const tasks = tasksOf(improvement, asker);
    assert.deepEqual(startableUnderGate([improvement], tasks, NO_TASKS_ELSEWHERE, NOW, TimeZone.UTC, fixed).map((task) => task.id), ['T4']);
  });
});
