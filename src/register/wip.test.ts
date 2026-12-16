import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TimeZone } from '../core/zone.ts';
import { testTask } from '../testing/task.ts';
import type { Task } from './fold.ts';
import type { SlicedGoal } from './focus.ts';
import { waitContext } from './waits.ts';
import { wipHold, type WipFocus } from './wip.ts';

const NOW = new Date(Date.UTC(2030, 0, 7, 9));

const FOCUS: WipFocus = {
  roadmapClass: 'Roadmap',
  maintenanceClass: 'Maintenance',
  defaultClass: 'Improvements',
  expedite: { critical: true, ownerP1: true },
  startHold: { mode: 'refuse', maxInProgress: 3 },
  allocation: { Roadmap: 60, Maintenance: 25, Improvements: 15 },
  allocationPolicy: 'work-conserving',
};

/** The hold before #2769: a class past its share is held until the week resets, whatever else its owner can do. */
const FIXED: WipFocus = { ...FOCUS, allocationPolicy: 'fixed' };

const OWNER = 'owner';

const TOOLING = testTask({ id: 'T9', workClass: 'Improvements' });
const ROADMAP = testTask({ id: 'T1', workClass: 'Roadmap' });

/** What the rule says of a start of `task`, with the other tasks of the register beside it. */
function holdOf(task: Task, others: readonly Task[], focus: WipFocus = FOCUS, oneCommit = false, spentClasses: ReadonlySet<string> = new Set()): string | undefined {
  const tasks = [task, ...others];
  const context = waitContext(new Map(tasks.map((held) => [held.id, held])), NOW, TimeZone.UTC);
  return wipHold({ task, status: 'in-progress', oneCommit, spentClasses }, tasks, context, focus, OWNER);
}

/** `count` tasks of `alpha` in progress, T101 up. */
function inProgress(count: number): Task[] {
  return Array.from({ length: count }, (_, index) => testTask({ id: `T${101 + index}`, status: 'in-progress', workClass: 'Maintenance' }));
}

describe('wipHold: a class that has spent its share of the week, under allocationPolicy fixed', () => {
  const SPENT: ReadonlySet<string> = new Set(['Improvements']);

  /** What the rule says of a start of `task` with Improvements spent and nothing else on its owner's list. */
  const spentHoldOf = (task: Task, focus: WipFocus = FIXED, oneCommit = false): string | undefined => holdOf(task, [], focus, oneCommit, SPENT);

  it('holds the start with no Roadmap work to go first, naming the share, the reset and the way past', () => {
    assert.equal(
      spentHoldOf(TOOLING),
      "T9 is Improvements work and Improvements has spent its share of the week [priorities.allocation]: it waits for the week's reset, or, for a one-commit fix, start it with --one-commit",
    );
  });

  it('says so ahead of the Roadmap work, as finishing that would not free the start', () => {
    assert.match(holdOf(TOOLING, [ROADMAP], FIXED, false, SPENT) ?? '', /has spent its share/);
  });

  it('holds a task no one classed, which counts as the default class', () => {
    assert.match(spentHoldOf(testTask({ id: 'T9' })) ?? '', /^T9 is Improvements work and Improvements has spent/);
  });

  it('leaves a class that has share left alone', () => {
    assert.equal(holdOf(testTask({ id: 'T9', workClass: 'Research' }), [], FIXED, false, SPENT), undefined);
  });

  it('holds nothing when the caller gave no spent classes', () => {
    const context = waitContext(new Map([[TOOLING.id, TOOLING]]), NOW, TimeZone.UTC);
    assert.equal(wipHold({ task: TOOLING, status: 'in-progress' }, [TOOLING], context, FIXED, OWNER), undefined);
  });

  it('holds no Roadmap or Maintenance start past its share: the share is a limit on Improvements work alone', () => {
    const spent = new Set(['Roadmap', 'Maintenance']);
    assert.equal(holdOf({ ...TOOLING, workClass: 'Roadmap' }, [], FIXED, false, spent), undefined);
    assert.equal(holdOf({ ...TOOLING, workClass: 'Maintenance' }, [], FIXED, false, spent), undefined);
  });

  it('lets --one-commit, an expedited task and an owner-sourced task through', () => {
    assert.equal(spentHoldOf(TOOLING, FIXED, true), undefined);
    assert.equal(spentHoldOf({ ...TOOLING, priority: 0 }), undefined);
    assert.equal(spentHoldOf({ ...TOOLING, source: OWNER }), undefined);
  });

  it('leaves a reopen of a verifying or done task alone and holds work that never finished', () => {
    assert.equal(spentHoldOf({ ...TOOLING, status: 'verifying' }), undefined);
    assert.equal(spentHoldOf({ ...TOOLING, status: 'done' }), undefined);
    assert.match(spentHoldOf({ ...TOOLING, status: 'waiting' }) ?? '', /has spent its share/);
    assert.match(spentHoldOf({ ...TOOLING, status: 'dropped' }) ?? '', /has spent its share/);
  });

  it('holds nothing with the rule off', () => {
    assert.equal(spentHoldOf(TOOLING, { ...FIXED, startHold: { mode: 'off', maxInProgress: 3 } }), undefined);
  });

  it('holds it whatever else its owner can do, in the same words: the 11-29 case stays held', () => {
    const reviews = ['T10', 'T11', 'T12'].map((id) => testTask({ id, workClass: 'Improvements' }));
    assert.equal(holdOf(TOOLING, reviews, FIXED, false, SPENT), spentHoldOf(TOOLING));
    assert.equal(holdOf(TOOLING, [testTask({ id: 'T5', workClass: 'Maintenance' })], FIXED, false, SPENT), spentHoldOf(TOOLING));
  });

  it("holds a class allocated 0 from the week's start, and never one the allocation leaves out", () => {
    const zero: WipFocus = { ...FIXED, allocation: { Roadmap: 60, Maintenance: 25, Improvements: 15, Research: 0 } };
    const research = testTask({ id: 'T9', workClass: 'Research' });
    assert.match(holdOf(research, [], zero, false, new Set(['Research'])) ?? '', /^T9 is Research work and Research has spent its share of the week \[priorities\.allocation\]: it waits/);
    assert.equal(holdOf(research, [], FIXED, false, SPENT), undefined);
  });
});

describe('wipHold: a class past its share, under allocationPolicy work-conserving (#2769)', () => {
  const SPENT: ReadonlySet<string> = new Set(['Improvements']);
  const FIX = testTask({ id: 'T5', workClass: 'Maintenance' });

  /** What the rule says of a start of `task` with Improvements spent, the owner's `others` beside it. */
  const spentHoldOf = (task: Task, others: readonly Task[], focus: WipFocus = FOCUS, oneCommit = false, spent: ReadonlySet<string> = SPENT): string | undefined =>
    holdOf(task, others, focus, oneCommit, spent);

  it('starts it while its owner has only work of that class waiting, as on 11-29 (three Improvements reviews refused, nothing else to do)', () => {
    const reviews = ['T10', 'T11', 'T12'].map((id) => testTask({ id, workClass: 'Improvements' }));
    assert.equal(spentHoldOf(TOOLING, reviews), undefined);
    assert.equal(spentHoldOf(TOOLING, [...reviews.slice(1), { ...TOOLING, id: 'T13', status: 'in-progress' }]), undefined);
    assert.equal(spentHoldOf(TOOLING, []), undefined);
    assert.equal(spentHoldOf(testTask({ id: 'T9' }), reviews), undefined, 'a task no one classed counts as the default class');
  });

  it('holds it while its owner has work of a class under its share that can move, naming the task and its class', () => {
    assert.equal(
      spentHoldOf(TOOLING, [FIX]),
      "T9 is Improvements work and Improvements has spent its share of the week, and alpha holds work under its class's share that can move: T5 (Maintenance); work that first [priorities.allocationPolicy], or, for a one-commit fix, start it with --one-commit",
    );
  });

  it('counts Roadmap work under its share the same way, and says so ahead of the Roadmap-first hold', () => {
    assert.match(spentHoldOf(TOOLING, [ROADMAP]) ?? '', /^T9 is Improvements work and Improvements has spent its share of the week, and alpha holds work under its class's share that can move: T1 \(Roadmap\);/);
  });

  it('counts a task in progress that can move, as the Roadmap-first hold does', () => {
    assert.match(spentHoldOf(TOOLING, [{ ...FIX, status: 'in-progress' }]) ?? '', /can move: T5 \(Maintenance\);/);
  });

  it('counts another class under its share outside Roadmap and Maintenance', () => {
    const research: WipFocus = { ...FOCUS, allocation: { Roadmap: 50, Maintenance: 25, Improvements: 15, Research: 10 } };
    assert.match(spentHoldOf(TOOLING, [testTask({ id: 'T6', workClass: 'Research' })], research) ?? '', /can move: T6 \(Research\);/);
  });

  it('names three tasks, then counts the rest', () => {
    const fixes = ['T5', 'T6', 'T7', 'T8'].map((id) => ({ ...FIX, id }));
    assert.match(spentHoldOf(TOOLING, [ROADMAP, ...fixes]) ?? '', /can move: T1 \(Roadmap\), T5 \(Maintenance\), T6 \(Maintenance\) and 2 more;/);
  });

  describe('work that holds nothing', () => {
    const cases: readonly (readonly [string, readonly Task[], ReadonlySet<string>?])[] = [
      ['a Maintenance task waiting on a decision', [{ ...FIX, status: 'waiting', waits: [{ kind: 'decision', who: 'lead' }] }]],
      ['a Maintenance task planned after a task not finished', [{ ...FIX, after: ['T2'] }, testTask({ id: 'T2', owner: 'bravo' })]],
      ['a Maintenance task verifying, done or dropped', [{ ...FIX, status: 'verifying' }, { ...FIX, id: 'T6', status: 'done' }, { ...FIX, id: 'T7', status: 'dropped' }]],
      ["another session's Roadmap and Maintenance work that can move", [{ ...ROADMAP, owner: 'bravo' }, { ...FIX, owner: 'bravo' }]],
      ['Maintenance work when Maintenance is past its share too', [FIX], new Set(['Improvements', 'Maintenance'])],
      ['work of a class the allocation leaves out', [testTask({ id: 'T6', workClass: 'Research' })]],
    ];
    for (const [name, others, spent] of cases) {
      it(name, () => assert.equal(spentHoldOf(TOOLING, others, FOCUS, false, spent ?? SPENT), undefined));
    }
  });

  it('holds a class allocated 0 all week as fixed does, with nothing else to do too: 0 means never, it never borrows', () => {
    const zero: WipFocus = { ...FOCUS, allocation: { Roadmap: 60, Maintenance: 25, Improvements: 15, Research: 0 } };
    const research = testTask({ id: 'T9', workClass: 'Research' });
    const spent = new Set(['Research']);
    const never = "T9 is Research work and Research has spent its share of the week [priorities.allocation]: it waits for the week's reset, or, for a one-commit fix, start it with --one-commit";
    assert.equal(spentHoldOf(research, [], zero, false, spent), never);
    assert.equal(spentHoldOf(research, [FIX], zero, false, spent), never);
    assert.equal(spentHoldOf(research, [], { ...zero, allocationPolicy: 'fixed' }, false, spent), never);
    assert.equal(spentHoldOf(research, [], zero, true, spent), undefined, '--one-commit still goes through');
    assert.equal(spentHoldOf(TOOLING, [{ ...research, id: 'T6' }], zero, false, new Set(['Improvements', 'Research'])), undefined, 'a class at 0 never holds another');
  });

  it('never holds a class the allocation leaves out', () => {
    assert.equal(spentHoldOf(testTask({ id: 'T9', workClass: 'Research' }), [FIX]), undefined);
  });

  it('lets --one-commit, an expedited task, an owner-sourced task and near-term prep through, as under fixed', () => {
    assert.equal(spentHoldOf(TOOLING, [FIX], FOCUS, true), undefined);
    assert.equal(spentHoldOf({ ...TOOLING, priority: 0 }, [FIX]), undefined);
    assert.equal(spentHoldOf({ ...TOOLING, source: OWNER }, [FIX]), undefined);
    const prep = { ...TOOLING, prepares: { goal: 'G', slice: 2 } };
    const tasks = [prep, FIX];
    const context = waitContext(new Map(tasks.map((held) => [held.id, held])), NOW, TimeZone.UTC);
    const goals: ReadonlyMap<string, SlicedGoal> = new Map([['G', { parent: null, rank: 1, slice: 2 }]]);
    assert.equal(wipHold({ task: prep, status: 'in-progress', spentClasses: SPENT, goals }, tasks, context, FOCUS, OWNER), undefined);
  });

  it('leaves a reopen of a verifying or done task alone and holds work that never finished', () => {
    const startedAt = '2030-01-07T08:00:00.000Z';
    assert.equal(spentHoldOf({ ...TOOLING, status: 'verifying', startedAt }, [FIX]), undefined);
    assert.equal(spentHoldOf({ ...TOOLING, status: 'done', startedAt }, [FIX]), undefined);
    assert.match(spentHoldOf({ ...TOOLING, status: 'waiting', startedAt }, [FIX]) ?? '', /has spent its share of the week, and alpha holds/);
    assert.match(spentHoldOf({ ...TOOLING, status: 'dropped', startedAt }, [FIX]) ?? '', /has spent its share of the week, and alpha holds/);
  });

  it('says the same in warn mode, and nothing with the rule off', () => {
    assert.equal(spentHoldOf(TOOLING, [FIX], { ...FOCUS, startHold: { mode: 'warn', maxInProgress: 3 } }), spentHoldOf(TOOLING, [FIX]));
    assert.equal(spentHoldOf(TOOLING, [FIX], { ...FOCUS, startHold: { mode: 'off', maxInProgress: 3 } }), undefined);
  });

  it('holds no Roadmap or Maintenance start past its share, as under fixed', () => {
    const spent = new Set(['Roadmap', 'Maintenance', 'Improvements']);
    assert.equal(spentHoldOf({ ...TOOLING, workClass: 'Roadmap' }, [FIX], FOCUS, false, spent), undefined);
    assert.equal(spentHoldOf({ ...TOOLING, workClass: 'Maintenance' }, [ROADMAP], FOCUS, false, spent), undefined);
  });

  it('still holds behind Roadmap work that can move once its share is past, by the Roadmap-first rule', () => {
    assert.match(spentHoldOf(TOOLING, [ROADMAP], FOCUS, false, new Set(['Improvements', 'Roadmap'])) ?? '', /^T9 is Improvements work and alpha holds Roadmap work that can move: T1; work that first \[priorities\.startHold\]/);
  });

  it('holds nothing when the caller gave no spent classes', () => {
    const context = waitContext(new Map([[TOOLING.id, TOOLING], [FIX.id, FIX]]), NOW, TimeZone.UTC);
    assert.equal(wipHold({ task: TOOLING, status: 'in-progress' }, [TOOLING, FIX], context, FOCUS, OWNER), undefined);
  });

  describe('a task another session waits on (T6455)', () => {
    const waitedHoldOf = (task: Task, others: readonly Task[], waitedOn: ReadonlySet<string>, focus: WipFocus = FOCUS): string | undefined => {
      const tasks = [task, ...others];
      const context = waitContext(new Map(tasks.map((held) => [held.id, held])), NOW, TimeZone.UTC);
      return wipHold({ task, status: 'in-progress', spentClasses: SPENT, budgetExempt: waitedOn }, tasks, context, focus, OWNER);
    };
    const WAITED: ReadonlySet<string> = new Set(['T9']);

    it('starts past the spent share under either policy, as a waited-on answer is never held for budget', () => {
      assert.equal(waitedHoldOf(TOOLING, [FIX], WAITED), undefined, 'work-conserving, with work under its share that can move');
      assert.equal(waitedHoldOf(TOOLING, [], WAITED, FIXED), undefined, 'fixed');
    });

    it('still holds a task no one else waits on', () => {
      assert.match(waitedHoldOf(TOOLING, [FIX], new Set(['T8'])) ?? '', /has spent its share of the week, and alpha holds/);
      assert.match(waitedHoldOf(TOOLING, [], new Set(['T8']), FIXED) ?? '', /has spent its share of the week \[priorities\.allocation\]/);
    });

    it('still waits behind Roadmap work that can move and at the in-progress limit', () => {
      assert.match(waitedHoldOf(TOOLING, [ROADMAP], WAITED) ?? '', /^T9 is Improvements work and alpha holds Roadmap work/);
      assert.match(waitedHoldOf(TOOLING, inProgress(3), WAITED) ?? '', /^alpha already has 3 tasks/);
    });
  });
});

describe('wipHold: Improvements work behind Roadmap work that can move', () => {
  it('holds the start, naming the Roadmap task and the way past', () => {
    assert.equal(
      holdOf(TOOLING, [ROADMAP]),
      'T9 is Improvements work and alpha holds Roadmap work that can move: T1; work that first [priorities.startHold], or, for a one-commit fix, start it with --one-commit',
    );
  });

  it('holds a task no one classed, which counts as the default class', () => {
    assert.match(holdOf(testTask({ id: 'T9' }), [ROADMAP]) ?? '', /^T9 is Improvements work/);
  });

  it('holds any class that is neither Roadmap nor Maintenance', () => {
    assert.match(holdOf(testTask({ id: 'T9', workClass: 'Research' }), [ROADMAP]) ?? '', /^T9 is Research work/);
  });

  it('counts a Roadmap task in progress as able to move', () => {
    assert.match(holdOf(TOOLING, [{ ...ROADMAP, status: 'in-progress' }]) ?? '', /can move: T1;/);
  });

  it('names three Roadmap tasks, then counts the rest', () => {
    const roadmap = ['T1', 'T2', 'T3', 'T4', 'T5'].map((id) => ({ ...ROADMAP, id }));
    assert.match(holdOf(TOOLING, roadmap) ?? '', /can move: T1, T2, T3 and 2 more;/);
  });

  it('leaves a Roadmap or Maintenance start alone', () => {
    assert.equal(holdOf({ ...TOOLING, workClass: 'Roadmap' }, [ROADMAP]), undefined);
    assert.equal(holdOf({ ...TOOLING, workClass: 'Maintenance' }, [ROADMAP]), undefined);
  });

  it('reads the class names of the config, as a team may rename them', () => {
    const renamed: WipFocus = { ...FOCUS, roadmapClass: 'Bets', maintenanceClass: 'Upkeep', defaultClass: 'Chores' };
    assert.equal(holdOf(testTask({ id: 'T9' }), [ROADMAP], renamed), undefined);
    assert.match(holdOf(testTask({ id: 'T9' }), [{ ...ROADMAP, workClass: 'Bets' }], renamed) ?? '', /^T9 is Chores work and alpha holds Bets work/);
  });

  describe('Roadmap work that cannot move holds nothing', () => {
    const cases: readonly (readonly [string, Task, readonly Task[]])[] = [
      ['waiting', { ...ROADMAP, status: 'waiting', waits: [{ kind: 'decision', who: 'lead' }] }, []],
      ['verifying', { ...ROADMAP, status: 'verifying' }, []],
      ['done', { ...ROADMAP, status: 'done' }, []],
      ['dropped', { ...ROADMAP, status: 'dropped' }, []],
      ['open with a wait left on it', { ...ROADMAP, waits: [{ kind: 'task', id: 'T7' }] }, [testTask({ id: 'T7', owner: 'bravo' })]],
      ['waiting on a wait that cleared, until its owner sets the next status', { ...ROADMAP, status: 'waiting', waits: [{ kind: 'task', id: 'T7' }] }, [testTask({ id: 'T7', owner: 'bravo', status: 'done' })]],
      ['planned after a task not finished', { ...ROADMAP, after: ['T2'] }, [testTask({ id: 'T2', owner: 'bravo' })]],
      ["another session's", { ...ROADMAP, owner: 'bravo' }, []],
    ];
    for (const [name, roadmap, rest] of cases) {
      it(name, () => assert.equal(holdOf(TOOLING, [roadmap, ...rest]), undefined));
    }
  });

  it('holds once every task the Roadmap task comes after is finished', () => {
    const needed = testTask({ id: 'T2', owner: 'bravo', status: 'done' });
    assert.match(holdOf(TOOLING, [{ ...ROADMAP, after: ['T2'] }, needed]) ?? '', /can move: T1;/);
  });
});

describe('wipHold: the in-progress limit', () => {
  it('holds a start at the limit, naming what to finish or put back', () => {
    assert.equal(
      holdOf(ROADMAP, inProgress(3)),
      'alpha already has 3 tasks in progress, at the limit of 3 [priorities.startHold.maxInProgress]: finish T101, T102, T103 or put one back (--status open) before T1, or, for a one-commit fix, start it with --one-commit',
    );
  });

  it('lets the start that reaches the limit through', () => {
    assert.equal(holdOf(ROADMAP, inProgress(2)), undefined);
  });

  it('holds every class alike', () => {
    assert.match(holdOf({ ...ROADMAP, workClass: 'Maintenance' }, inProgress(3)) ?? '', /^alpha already has 3 tasks/);
    assert.match(holdOf(TOOLING, inProgress(3)) ?? '', /^alpha already has 3 tasks/);
  });

  it("counts only the owner's own tasks in progress", () => {
    assert.equal(holdOf(ROADMAP, inProgress(3).map((task) => ({ ...task, owner: 'bravo' }))), undefined);
  });

  it('counts no status but in-progress', () => {
    assert.equal(holdOf(ROADMAP, inProgress(3).map((task) => ({ ...task, status: 'verifying' }))), undefined);
  });

  it('reads the limit from the config', () => {
    assert.equal(holdOf(ROADMAP, inProgress(3), { ...FOCUS, startHold: { mode: 'refuse', maxInProgress: 4 } }), undefined);
    assert.match(holdOf(ROADMAP, inProgress(1), { ...FOCUS, startHold: { mode: 'refuse', maxInProgress: 1 } }) ?? '', /^alpha already has 1 tasks in progress, at the limit of 1/);
  });

  it('names three tasks past a long list, then counts the rest', () => {
    assert.match(holdOf(ROADMAP, inProgress(5)) ?? '', /finish T101, T102, T103 and 2 more or put one back/);
  });

  it('says the Roadmap hold first when both hold', () => {
    assert.match(holdOf(TOOLING, [ROADMAP, ...inProgress(3)]) ?? '', /^T9 is Improvements work/);
  });
});

describe('wipHold: what is exempt', () => {
  const heldBoth = [ROADMAP, ...inProgress(3)];

  it('passes --one-commit past both holds', () => {
    assert.equal(holdOf(TOOLING, heldBoth, FOCUS, true), undefined);
  });

  it('passes an owner-sourced task past both holds, at any priority', () => {
    assert.equal(holdOf({ ...TOOLING, source: OWNER, priority: 3 }, heldBoth), undefined);
  });

  it('passes an expedite-band task past the limit', () => {
    assert.equal(holdOf({ ...ROADMAP, workClass: 'Maintenance', critical: true }, inProgress(3)), undefined);
  });

  it('holds a critical task when the expedite arm is off', () => {
    const noExpedite: WipFocus = { ...FOCUS, expedite: { critical: false, ownerP1: true } };
    assert.match(holdOf({ ...ROADMAP, workClass: 'Maintenance', critical: true }, inProgress(3), noExpedite) ?? '', /^alpha already has 3 tasks/);
  });

  describe('near-term prep (T2453)', () => {
    const GOALS: ReadonlyMap<string, SlicedGoal> = new Map([
      ['G', { parent: null, rank: 1, slice: 2 }],
      ['U', { parent: null, rank: null, slice: 2 }],
    ]);
    const prep = (goal: string, slice: number): Task => ({ ...TOOLING, prepares: { goal, slice } });
    const prepHoldOf = (task: Task, others: readonly Task[], spentClasses: ReadonlySet<string> = new Set()): string | undefined => {
      const tasks = [task, ...others];
      const context = waitContext(new Map(tasks.map((held) => [held.id, held])), NOW, TimeZone.UTC);
      return wipHold({ task, status: 'in-progress', spentClasses, goals: GOALS }, tasks, context, FOCUS, OWNER);
    };

    it('passes prep for the open or the next slice past the Roadmap-first and the class-share holds', () => {
      assert.equal(prepHoldOf(prep('G', 2), [ROADMAP]), undefined);
      assert.equal(prepHoldOf(prep('G', 3), [ROADMAP], new Set(['Improvements'])), undefined);
    });

    it('holds near-term prep at the in-progress limit, as it is started work too', () => {
      assert.match(prepHoldOf(prep('G', 3), inProgress(3)) ?? '', /^alpha already has 3 tasks/);
    });

    it('holds a lapsed marker as any other start: a later slice, an unranked goal, a goal no record names', () => {
      for (const task of [prep('G', 4), prep('U', 2), prep('X', 1)]) {
        assert.match(prepHoldOf(task, [ROADMAP]) ?? '', /^T9 is Improvements work and alpha holds Roadmap work/);
      }
    });

    it('counts no marker when the caller gave no goal records', () => {
      assert.match(holdOf(prep('G', 2), [ROADMAP]) ?? '', /^T9 is Improvements work/);
    });
  });

  it('holds a critical task of a class that is not Maintenance, which no expedite covers', () => {
    assert.match(holdOf({ ...TOOLING, critical: true }, heldBoth) ?? '', /^T9 is Improvements work/);
  });
});

describe('wipHold: what it never judges', () => {
  const heldBoth = [ROADMAP, ...inProgress(3)];

  it('holds nothing with the rule off', () => {
    assert.equal(holdOf(TOOLING, heldBoth, { ...FOCUS, startHold: { mode: 'off', maxInProgress: 3 } }), undefined);
  });

  it('says the same in warn mode as in refuse mode: the caller decides what a hold does', () => {
    assert.equal(holdOf(TOOLING, heldBoth, { ...FOCUS, startHold: { mode: 'warn', maxInProgress: 3 } }), holdOf(TOOLING, heldBoth));
  });

  it('never holds setting a task in progress again', () => {
    assert.equal(holdOf({ ...TOOLING, status: 'in-progress' }, heldBoth), undefined);
  });

  it('never holds a reopen of a verifying or done task, by the class rule or the cap', () => {
    const startedAt = '2030-01-07T08:00:00.000Z';
    assert.equal(holdOf({ ...TOOLING, status: 'verifying', startedAt }, heldBoth), undefined);
    assert.equal(holdOf({ ...TOOLING, status: 'done', startedAt }, heldBoth), undefined);
    assert.equal(holdOf({ ...ROADMAP, status: 'verifying', startedAt }, inProgress(3)), undefined);
    assert.equal(holdOf({ ...ROADMAP, status: 'done', startedAt }, inProgress(3)), undefined);
  });

  it('holds work that never finished as it holds a first start, however far it got', () => {
    const startedAt = '2030-01-07T08:00:00.000Z';
    assert.match(holdOf({ ...TOOLING, status: 'waiting', startedAt }, heldBoth) ?? '', /^T9 is Improvements work/);
    assert.match(holdOf({ ...TOOLING, status: 'dropped', startedAt }, heldBoth) ?? '', /^T9 is Improvements work/);
  });

  it('never counts the started task itself', () => {
    assert.equal(holdOf({ ...ROADMAP, status: 'open' }, inProgress(2)), undefined);
    assert.equal(holdOf(ROADMAP, []), undefined);
  });

  it('judges no other status', () => {
    const context = waitContext(new Map(heldBoth.map((held) => [held.id, held])), NOW, TimeZone.UTC);
    assert.equal(wipHold({ task: TOOLING, status: 'waiting', oneCommit: false }, heldBoth, context, FOCUS, OWNER), undefined);
    assert.equal(wipHold({ task: TOOLING, status: 'done', oneCommit: false }, heldBoth, context, FOCUS, OWNER), undefined);
  });

  it('reads a task the Roadmap task comes after from the rest of the team tree', () => {
    const needed = testTask({ id: 'T2', owner: 'bravo' });
    const roadmap = { ...ROADMAP, after: ['T2'] };
    const tasks = [TOOLING, roadmap];
    const here = new Map(tasks.map((held) => [held.id, held]));
    const open = waitContext(here, NOW, TimeZone.UTC, new Map([['T2', { team: 'web', task: needed }]]));
    const done = waitContext(here, NOW, TimeZone.UTC, new Map([['T2', { team: 'web', task: { ...needed, status: 'done' } }]]));
    assert.equal(wipHold({ task: TOOLING, status: 'in-progress', oneCommit: false }, tasks, open, FOCUS, OWNER), undefined);
    assert.match(wipHold({ task: TOOLING, status: 'in-progress', oneCommit: false }, tasks, done, FOCUS, OWNER) ?? '', /can move: T1;/);
  });
});
