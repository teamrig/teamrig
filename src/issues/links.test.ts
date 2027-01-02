import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Task } from '../register/fold.ts';
import { testTask } from '../testing/task.ts';
import type { LinkedIssue } from './issue.ts';
import { changedIssues, planLinks, refTarget, taskTree } from './links.ts';

const REPO = 'acme/web';

function tasks(...list: Task[]): Map<string, Task> {
  return new Map(list.map((task) => [task.id, task]));
}

function mirrored(id: string, number: number, overrides: Partial<Task> = {}): Task {
  return testTask({ id, ref: `gh:${REPO}#${number}`, ...overrides });
}

function issue(number: number, overrides: Partial<LinkedIssue> = {}): LinkedIssue {
  return { number, hostId: 1000 + number, parent: undefined, blockedBy: [], ...overrides };
}

describe('refTarget', () => {
  it('reads an issue ref, and nothing from no ref or another kind', () => {
    assert.deepEqual(refTarget({ ref: 'gh:Acme/Web#12' }), { repo: 'acme/web', number: 12 });
    assert.equal(refTarget({ ref: null }), undefined);
    assert.equal(refTarget({ ref: 'https://example.com/12' }), undefined);
    assert.equal(refTarget({ ref: 'gh:acme#12' }), undefined);
  });
});

describe('planLinks', () => {
  it('makes each part of a whole its sub-issue and its blocker', () => {
    const plan = planLinks(tasks(mirrored('T9', 9, { level: 'feature', after: ['T10', 'T11'] }), mirrored('T10', 10), mirrored('T11', 11)), REPO, [issue(9), issue(10), issue(11)]);
    assert.deepEqual(plan.writes, [
      { kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 10 }, blockerId: 1010 },
      { kind: 'sub-issue', parent: { repo: REPO, number: 9 }, child: { repo: REPO, number: 10 }, childId: 1010 },
      { kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 11 }, blockerId: 1011 },
      { kind: 'sub-issue', parent: { repo: REPO, number: 9 }, child: { repo: REPO, number: 11 }, childId: 1011 },
    ]);
    assert.deepEqual([plan.present, plan.otherParent, plan.manyWholes, plan.otherRepo, plan.missing], [0, 0, 0, 0, 0]);
    assert.equal(changedIssues(plan), 1);
  });

  it('makes a task planned after another blocked by it, never its sub-issue (T3155)', () => {
    const plan = planLinks(tasks(mirrored('T9', 9, { after: ['T10'] }), mirrored('T10', 10)), REPO, [issue(9), issue(10)]);
    assert.deepEqual(plan.writes, [{ kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 10 }, blockerId: 1010 }]);
  });

  it("takes off a sub-issue under a task only planned after it, a dropped one too, first, and keeps a feature's and a person's (T3155)", () => {
    const plan = planLinks(
      tasks(
        mirrored('T9', 9, { after: ['T10'] }),
        mirrored('T19', 9, { level: 'feature', after: ['T11'] }),
        mirrored('T10', 10),
        mirrored('T11', 11),
        mirrored('T8', 8, { status: 'dropped', after: ['T12'] }),
        mirrored('T12', 12),
        mirrored('T7', 7, { after: ['T13'] }),
        mirrored('T13', 13),
      ),
      REPO,
      [issue(7), issue(8), issue(9, { blockedBy: [10, 11] }), issue(10, { parent: { repo: REPO, number: 9 } }), issue(11, { parent: { repo: REPO, number: 9 } }), issue(12, { parent: { repo: REPO, number: 8 } }), issue(13, { parent: { repo: REPO, number: 4 } })],
    );
    assert.deepEqual(plan.writes.slice(0, 2), [
      { kind: 'sub-issue-remove', parent: { repo: REPO, number: 9 }, child: { repo: REPO, number: 10 }, childId: 1010 },
      { kind: 'sub-issue-remove', parent: { repo: REPO, number: 8 }, child: { repo: REPO, number: 12 }, childId: 1012 },
    ]);
    assert.deepEqual(plan.writes.slice(2), [{ kind: 'blocked-by', target: { repo: REPO, number: 7 }, blocker: { repo: REPO, number: 13 }, blockerId: 1013 }]);
    assert.equal(changedIssues(plan), 3);
  });

  it('puts a part a plain after edge held under its goal once that sub-issue is taken off (T3155)', () => {
    const plan = planLinks(
      tasks(mirrored('T9', 9, { after: ['T10'] }), mirrored('T8', 8, { level: 'feature', after: ['T10'] }), mirrored('T10', 10)),
      REPO,
      [issue(8), issue(9, { blockedBy: [10] }), issue(10, { parent: { repo: REPO, number: 9 } })],
    );
    assert.deepEqual(
      plan.writes.map((write) => write.kind),
      ['sub-issue-remove', 'blocked-by', 'sub-issue'],
    );
    assert.equal(plan.otherParent, 0);
  });

  it('keeps a sub-issue that one task of an issue names as a part while another task of that issue is only planned after it (T3155, T3352)', () => {
    const plan = planLinks(
      tasks(mirrored('T9', 9, { level: 'feature', after: ['T10'] }), mirrored('T19', 9, { after: ['T10'] }), mirrored('T10', 10)),
      REPO,
      [issue(9, { blockedBy: [10] }), issue(10, { parent: { repo: REPO, number: 9 } })],
    );
    assert.deepEqual(plan.writes, []);
    assert.equal(plan.present, 2);
  });

  it('adds nothing the host already has, and counts it present', () => {
    const plan = planLinks(tasks(mirrored('T9', 9, { level: 'feature', after: ['T10'] }), mirrored('T10', 10)), REPO, [issue(9, { blockedBy: [10] }), issue(10, { parent: { repo: REPO, number: 9 } })]);
    assert.deepEqual(plan.writes, []);
    assert.equal(plan.present, 2);
    assert.equal(changedIssues(plan), 0);
  });

  it('keeps a parent a person set on the host, in this repository or another, adding only the blocker', () => {
    for (const parent of [{ repo: REPO, number: 4 }, { repo: 'acme/api', number: 9 }]) {
      const plan = planLinks(tasks(mirrored('T9', 9, { level: 'feature', after: ['T10'] }), mirrored('T10', 10)), REPO, [issue(9), issue(10, { parent })]);
      assert.deepEqual(
        plan.writes.map((write) => write.kind),
        ['blocked-by'],
      );
      assert.equal(plan.otherParent, 1);
    }
  });

  it('plans one link per issue pair when two tasks hold one issue, so no add repeats one GitHub has taken (T3352)', () => {
    const plan = planLinks(
      tasks(mirrored('T9', 9, { level: 'feature', after: ['T10', 'T11'] }), mirrored('T10', 10), mirrored('T11', 10), mirrored('T8', 9, { waits: [{ kind: 'task', id: 'T10' }] })),
      REPO,
      [issue(9), issue(10)],
    );
    assert.deepEqual(plan.writes, [
      { kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 10 }, blockerId: 1010 },
      { kind: 'sub-issue', parent: { repo: REPO, number: 9 }, child: { repo: REPO, number: 10 }, childId: 1010 },
    ]);
    assert.equal(plan.manyWholes, 0);
    const present = planLinks(tasks(mirrored('T9', 9, { level: 'feature', after: ['T10', 'T11'] }), mirrored('T10', 10), mirrored('T11', 10)), REPO, [issue(9, { blockedBy: [10] }), issue(10, { parent: { repo: REPO, number: 9 } })]);
    assert.deepEqual([present.writes, present.present], [[], 2]);
  });

  it('links no issue to itself when a task is planned after another task of the same issue', () => {
    const plan = planLinks(tasks(mirrored('T9', 9, { after: ['T10'] }), mirrored('T10', 9)), REPO, [issue(9)]);
    assert.deepEqual(plan.writes, []);
    assert.deepEqual([plan.present, plan.otherParent, plan.manyWholes, plan.otherRepo, plan.missing], [0, 0, 0, 0, 0]);
  });

  it('makes no link between two tasks that hold the same issue, and still links each to a third one (#1386, spec from #1389)', () => {
    const plan = planLinks(tasks(mirrored('T9', 9, { level: 'feature', after: ['T10', 'T11'] }), mirrored('T10', 9), mirrored('T11', 11)), REPO, [issue(9), issue(11)]);
    assert.deepEqual(plan.writes, [
      { kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 11 }, blockerId: 1011 },
      { kind: 'sub-issue', parent: { repo: REPO, number: 9 }, child: { repo: REPO, number: 11 }, childId: 1011 },
    ]);
  });

  it('gives a part of two wholes no parent, only a blocker on each', () => {
    const plan = planLinks(tasks(mirrored('T8', 8, { level: 'feature', after: ['T10'] }), mirrored('T9', 9, { level: 'feature', after: ['T10'] }), mirrored('T10', 10)), REPO, [issue(8), issue(9), issue(10)]);
    assert.deepEqual(
      plan.writes.map((write) => write.kind),
      ['blocked-by', 'blocked-by'],
    );
    assert.equal(plan.manyWholes, 2);
    assert.equal(changedIssues(plan), 2);
  });

  it('counts an edge to another repository, and one whose issue the host did not list, and writes neither', () => {
    const plan = planLinks(
      tasks(mirrored('T9', 9, { level: 'feature', after: ['T10', 'T11'] }), testTask({ id: 'T10', ref: 'gh:acme/api#3' }), mirrored('T11', 11)),
      REPO,
      [issue(9)],
    );
    assert.deepEqual(plan.writes, []);
    assert.deepEqual([plan.otherRepo, plan.missing], [1, 1]);
  });

  it('makes a task blocked by each task it waits on, once, but never its parent', () => {
    const waits = [
      { kind: 'task', id: 'T10' },
      { kind: 'task', id: 'T10' },
      { kind: 'task', id: 'T11' },
      { kind: 'approval', who: 'lead' },
    ] as const;
    const plan = planLinks(
      tasks(mirrored('T9', 9, { status: 'waiting', waits, level: 'feature', after: ['T11'] }), mirrored('T10', 10), mirrored('T11', 11), mirrored('T8', 8, { level: 'feature', after: ['T10'] })),
      REPO,
      [issue(8), issue(9), issue(10), issue(11)],
    );
    assert.deepEqual(plan.writes, [
      { kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 11 }, blockerId: 1011 },
      { kind: 'sub-issue', parent: { repo: REPO, number: 9 }, child: { repo: REPO, number: 11 }, childId: 1011 },
      { kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 10 }, blockerId: 1010 },
      { kind: 'blocked-by', target: { repo: REPO, number: 8 }, blocker: { repo: REPO, number: 10 }, blockerId: 1010 },
      { kind: 'sub-issue', parent: { repo: REPO, number: 8 }, child: { repo: REPO, number: 10 }, childId: 1010 },
    ]);
    assert.equal(plan.manyWholes, 0);
  });

  it('counts a wait on another repository\'s task, and adds no blocker the host already has', () => {
    const plan = planLinks(
      tasks(mirrored('T9', 9, { status: 'waiting', waits: [{ kind: 'task', id: 'T10' }, { kind: 'task', id: 'T11' }] }), testTask({ id: 'T10', ref: 'gh:acme/api#3' }), mirrored('T11', 11)),
      REPO,
      [issue(9, { blockedBy: [11] }), issue(11)],
    );
    assert.deepEqual(plan.writes, []);
    assert.deepEqual([plan.present, plan.otherRepo], [1, 1]);
  });

  it('makes no link from or to a dropped task, an unmirrored one, one not in the register or another repository', () => {
    const plan = planLinks(
      tasks(
        mirrored('T9', 9, { level: 'feature', after: ['T10', 'T11', 'T12'] }),
        mirrored('T10', 10, { status: 'dropped' }),
        testTask({ id: 'T11' }),
        mirrored('T5', 5, { status: 'dropped', level: 'feature', after: ['T13'] }),
        mirrored('T13', 13),
        testTask({ id: 'T6', ref: 'gh:acme/api#6', level: 'feature', after: ['T13'] }),
      ),
      REPO,
      [issue(5), issue(9), issue(10), issue(13)],
    );
    assert.deepEqual(plan.writes, []);
    assert.deepEqual([plan.present, plan.otherRepo, plan.missing], [0, 0, 0]);
  });
});

describe('taskTree', () => {
  it("holds a feature, its parts and theirs, never what one is only planned after or waits on (T7442)", () => {
    const all = tasks(
      mirrored('T9', 9, { level: 'feature', after: ['T10', 'T11', 'T99'] }),
      mirrored('T10', 10, { level: 'feature', after: ['T12'] }),
      mirrored('T11', 11, { after: ['T13'], status: 'waiting', waits: [{ kind: 'task', id: 'T14' }] }),
      mirrored('T12', 12),
      mirrored('T13', 13),
      mirrored('T14', 14),
    );
    assert.deepEqual([...taskTree(all, 'T9')].sort(), ['T10', 'T11', 'T12', 'T9']);
    assert.deepEqual([...taskTree(all, 'T11')], ['T11']);
  });

  it('ends on features that hold each other, and is empty for a task not in the register (T7442)', () => {
    const all = tasks(mirrored('T9', 9, { level: 'feature', after: ['T10'] }), mirrored('T10', 10, { level: 'feature', after: ['T9'] }));
    assert.deepEqual([...taskTree(all, 'T9')].sort(), ['T10', 'T9']);
    assert.deepEqual([...taskTree(all, 'T1')], []);
  });
});

describe('planLinks within one tree', () => {
  it("plans the tree's links only, a part's blocker outside it among them, and no other task's (T7442)", () => {
    const all = tasks(
      mirrored('T9', 9, { level: 'feature', after: ['T10'] }),
      mirrored('T10', 10, { after: ['T13'] }),
      mirrored('T13', 13, { after: ['T14'] }),
      mirrored('T14', 14),
      mirrored('T8', 8, { level: 'feature', after: ['T14', 'T15'] }),
      testTask({ id: 'T15', ref: 'gh:acme/api#3' }),
    );
    const plan = planLinks(all, REPO, [issue(8), issue(9), issue(10), issue(13), issue(14)], taskTree(all, 'T9'));
    assert.deepEqual(plan.writes, [
      { kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 10 }, blockerId: 1010 },
      { kind: 'sub-issue', parent: { repo: REPO, number: 9 }, child: { repo: REPO, number: 10 }, childId: 1010 },
      { kind: 'blocked-by', target: { repo: REPO, number: 10 }, blocker: { repo: REPO, number: 13 }, blockerId: 1013 },
    ]);
    assert.deepEqual([plan.present, plan.otherParent, plan.manyWholes, plan.otherRepo, plan.missing], [0, 0, 0, 0, 0]);
  });

  it('gives a part that a feature outside the tree holds too no parent, as a run over every task would (T7442)', () => {
    const all = tasks(mirrored('T8', 8, { level: 'feature', after: ['T10'] }), mirrored('T9', 9, { level: 'feature', after: ['T10'] }), mirrored('T10', 10));
    const plan = planLinks(all, REPO, [issue(8), issue(9), issue(10)], taskTree(all, 'T9'));
    assert.deepEqual(plan.writes, [{ kind: 'blocked-by', target: { repo: REPO, number: 9 }, blocker: { repo: REPO, number: 10 }, blockerId: 1010 }]);
    assert.equal(plan.manyWholes, 1);
  });

  it("takes off no sub-issue of a task outside the tree, so its part keeps that parent and gets only its blocker (T7442)", () => {
    const all = tasks(mirrored('T8', 8, { after: ['T10'] }), mirrored('T9', 9, { level: 'feature', after: ['T10'] }), mirrored('T10', 10));
    const issues = [issue(8, { blockedBy: [10] }), issue(9), issue(10, { parent: { repo: REPO, number: 8 } })];
    const scoped = planLinks(all, REPO, issues, taskTree(all, 'T9'));
    assert.deepEqual(scoped.writes.map((write) => write.kind), ['blocked-by']);
    assert.equal(scoped.otherParent, 1);
    assert.deepEqual(planLinks(all, REPO, issues, taskTree(all, 'T8')).writes.map((write) => write.kind), ['sub-issue-remove']);
  });

  it('keeps a sub-issue a feature outside the tree asks for on the same issue (T3352, T7442)', () => {
    const all = tasks(mirrored('T9', 9, { level: 'feature', after: ['T10'] }), mirrored('T19', 9, { after: ['T10'] }), mirrored('T10', 10));
    const plan = planLinks(all, REPO, [issue(9, { blockedBy: [10] }), issue(10, { parent: { repo: REPO, number: 9 } })], taskTree(all, 'T19'));
    assert.deepEqual(plan.writes, []);
  });
});
