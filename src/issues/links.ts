/**
 * Issue links from the task tree, between two tasks whose refs are issues of one repository. A goal is a feature
 * (`update T9 --level feature --after T10,T11`, T3155) and the tasks it is planned after are its parts: each part
 * blocks the feature and, with one feature only, becomes its sub-issue, since an issue has one parent at most. Any
 * other `after` edge is plain ordering (`update T9 --after T10`): the later task is blocked by the earlier one and never
 * its parent. A started task cannot take an `after` edge, so it waits on a task instead (`set --waits task:T10`): that
 * wait makes it blocked by the other task's issue too. Links are added, and one kind only is taken off: a sub-issue
 * under a task that is not a feature and only planned after it, as issue links made every after edge a sub-issue
 * before (T3155). Any other link a person set on the host stays. A link is between two issues, not two tasks: two
 * tasks can hold one issue, so the edges are kept once per issue pair, and an edge between two tasks of one issue makes
 * no link (T3352).
 */

import type { Task } from '../register/fold.ts';
import { isFeature } from '../register/model.ts';
import type { IssueTarget } from './host.ts';
import type { LinkedIssue } from './issue.ts';
import { parseRef } from './ref.ts';

/** One link to add, a sub-issue under its parent or a blocker on the issue it blocks, or a sub-issue to take off. */
export type LinkWrite =
  | { readonly kind: 'sub-issue'; readonly parent: IssueTarget; readonly child: IssueTarget; readonly childId: number }
  | { readonly kind: 'blocked-by'; readonly target: IssueTarget; readonly blocker: IssueTarget; readonly blockerId: number }
  | SubIssueRemove;

/** A sub-issue to take off its parent. */
export interface SubIssueRemove {
  readonly kind: 'sub-issue-remove';
  readonly parent: IssueTarget;
  readonly child: IssueTarget;
  readonly childId: number;
}

/** The links to add on one repository, and how many of the tree's links were left, by why. */
export interface LinkPlan {
  readonly writes: readonly LinkWrite[];
  /** Links the host already has. */
  readonly present: number;
  /** Parts under another parent on the host, so only their blocked-by links are added. */
  readonly otherParent: number;
  /** Parts that more than one whole is planned after: they get no parent, only blocked-by links. */
  readonly manyWholes: number;
  /** Edges whose other task's issue is in another repository: GitHub links them by hand only. */
  readonly otherRepo: number;
  /** Edges whose issue the host's read did not have (deleted or moved). */
  readonly missing: number;
}

/** The issue a task's ref names, or undefined when it names none. */
export function refTarget(task: Pick<Task, 'ref'>): IssueTarget | undefined {
  return parseRef(task.ref);
}

/**
 * One edge between two tasks of the repository: the whole is a feature planned after the part (which asks for the
 * blocker and the sub-issue), or another task planned after it or waiting on it (which ask for the blocker only).
 */
interface Edge {
  readonly whole: IssueTarget;
  readonly part: IssueTarget;
  readonly sub: boolean;
}

/** The ids `task` is planned after or waits on, once each; each asks for a sub-issue when `task` is a feature and plans it. */
function partsOf(task: Task): readonly { readonly id: string; readonly sub: boolean }[] {
  const parts = isFeature(task) ? task.after : [];
  const waited = task.waits.flatMap((reason) => (reason.kind === 'task' ? [reason.id] : []));
  const ordered = [...new Set([...task.after, ...waited])].filter((id) => !parts.includes(id));
  return [...parts.map((id) => ({ id, sub: true })), ...ordered.map((id) => ({ id, sub: false }))];
}

/**
 * The ids of `root` and every task under it: a feature's parts, and theirs when a part is a feature too. A task only
 * planned after or waiting on another does not hold it, so ordering never widens the tree.
 */
export function taskTree(tasks: ReadonlyMap<string, Task>, root: string): ReadonlySet<string> {
  const tree = new Set<string>();
  const left = [root];
  for (let id = left.pop(); id !== undefined; id = left.pop()) {
    const task = tasks.get(id);
    if (task === undefined || tree.has(id)) {
      continue;
    }
    tree.add(id);
    left.push(...(isFeature(task) ? task.after : []));
  }
  return tree;
}

/**
 * The sub-issues to take off: an issue under the issue of a task that is not a feature and only planned after it.
 * issue links made every after edge a sub-issue before a goal was a feature (T3155), and those hang 75 ordered issues
 * under issues they are not part of. A dropped task's link goes too, as the plan that made it no longer holds.
 */
function orderedSubIssues(tasks: ReadonlyMap<string, Task>, repo: string, byNumber: ReadonlyMap<number, LinkedIssue>, within: ReadonlySet<string> | undefined): SubIssueRemove[] {
  const removes: SubIssueRemove[] = [];
  for (const whole of tasks.values()) {
    const wholeTarget = refTarget(whole);
    if (wholeTarget?.repo !== repo || isFeature(whole) || within?.has(whole.id) === false) {
      continue;
    }
    for (const id of whole.after) {
      const partTarget = refTarget(tasks.get(id) ?? { ref: null });
      const part = partTarget?.repo === repo ? byNumber.get(partTarget.number) : undefined;
      if (partTarget !== undefined && part?.parent?.repo === repo && part.parent.number === wholeTarget.number) {
        removes.push({ kind: 'sub-issue-remove', parent: wholeTarget, child: partTarget, childId: part.hostId });
      }
    }
  }
  return removes;
}

/** The edges the tasks `within` (every task when undefined) ask for on `repo`, once per issue pair, and how many lead to another repository. */
function edgesOf(tasks: ReadonlyMap<string, Task>, repo: string, within: ReadonlySet<string> | undefined): { readonly edges: ReadonlyMap<string, Edge>; readonly otherRepo: number } {
  const edges = new Map<string, Edge>();
  let otherRepo = 0;
  for (const whole of tasks.values()) {
    const wholeTarget = refTarget(whole);
    if (whole.status === 'dropped' || wholeTarget?.repo !== repo || within?.has(whole.id) === false) {
      continue;
    }
    for (const { id, sub } of partsOf(whole)) {
      const part = tasks.get(id);
      const partTarget = part === undefined || part.status === 'dropped' ? undefined : refTarget(part);
      if (partTarget === undefined) {
        continue;
      }
      if (partTarget.repo !== repo) {
        otherRepo += 1;
      } else if (partTarget.number !== wholeTarget.number) {
        // GitHub takes each link once: a second add of one pair fails the run with a 422, so a pair held twice is one edge,
        // a sub-issue when either of its task edges asks for one.
        const key = `${wholeTarget.number}>${partTarget.number}`;
        edges.set(key, { whole: wholeTarget, part: partTarget, sub: sub || (edges.get(key)?.sub ?? false) });
      }
    }
  }
  return { edges, otherRepo };
}

/**
 * The links the tasks' parts, `after` edges and task waits ask for on `repo` (`owner/name`, lowercase) that `issues`,
 * the host's read of it, does not have yet, after the sub-issues an `after` edge alone made, taken off first so a part
 * they held can go under its goal. A dropped task makes no link: its plan no longer holds. `within` (a `taskTree`)
 * limits the plan to the links those tasks ask for; what another task asks of the same issues still counts, so a part
 * of a feature outside the tree too gets no parent, as a run over every task would leave it.
 */
export function planLinks(tasks: ReadonlyMap<string, Task>, repo: string, issues: readonly LinkedIssue[], within?: ReadonlySet<string>): LinkPlan {
  const { edges: all } = edgesOf(tasks, repo, undefined);
  const { edges, otherRepo } = edgesOf(tasks, repo, within);
  const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
  // Two tasks can hold one issue (T3352): a sub-issue one of them names as a part stays, though the other is only
  // planned after it, or each run would take it off and put it back.
  const removes = orderedSubIssues(tasks, repo, byNumber, within).filter((remove) => all.get(`${remove.parent.number}>${remove.child.number}`)?.sub !== true);
  const freed = new Set(removes.map((remove) => remove.child.number));
  const wholesOf = new Map<number, number>();
  for (const edge of [...all.values()].filter((each) => each.sub)) {
    wholesOf.set(edge.part.number, (wholesOf.get(edge.part.number) ?? 0) + 1);
  }
  const writes: LinkWrite[] = [...removes];
  let present = 0;
  let otherParent = 0;
  let manyWholes = 0;
  let missing = 0;
  for (const edge of edges.values()) {
    const whole = byNumber.get(edge.whole.number);
    const part = byNumber.get(edge.part.number);
    if (whole === undefined || part === undefined) {
      missing += 1;
      continue;
    }
    if (whole.blockedBy.includes(part.number)) {
      present += 1;
    } else {
      writes.push({ kind: 'blocked-by', target: edge.whole, blocker: edge.part, blockerId: part.hostId });
    }
    if (!edge.sub) {
      continue;
    }
    if ((wholesOf.get(part.number) ?? 0) > 1) {
      manyWholes += 1;
    } else if (part.parent?.repo === repo && part.parent.number === whole.number) {
      present += 1;
    } else if (part.parent !== undefined && !freed.has(part.number)) {
      otherParent += 1;
    } else {
      writes.push({ kind: 'sub-issue', parent: edge.whole, child: edge.part, childId: part.hostId });
    }
  }
  return { writes, present, otherParent, manyWholes, otherRepo, missing };
}

/** The issues a plan writes on: a sub-issue's parent, a blocker's blocked issue. */
export function changedIssues(plan: Pick<LinkPlan, 'writes'>): number {
  return new Set(plan.writes.map((write) => (write.kind === 'blocked-by' ? write.target.number : write.parent.number))).size;
}
