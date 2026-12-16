import { holdsDescription } from '../register/description-cut.ts';
import type { Task } from '../register/fold.ts';
import { ACTIVE_STATUSES, isImportSource, isTrackerRef, type ImportSource } from '../register/model.ts';
import type { ImportChanges, ImportInput, StatusInput } from '../register/policy.ts';
import type { HostIssue } from '../issues/issue.ts';
import { issueTask, type ImportRules, type ImportTracker, type IssueTask } from './map.ts';
import { issueTrust } from './trust.ts';

/** How a tracker closed an issue, in the note the sync writes; any other reason is left out. */
const CLOSE_REASONS: ReadonlyMap<string, string> = new Map([
  ['COMPLETED', 'completed'],
  ['NOT_PLANNED', 'not planned'],
  ['DUPLICATE', 'a duplicate'],
]);

/** One write of a sync, judged again under the register's lock when it runs (register.ts). */
export type SyncStep =
  | { readonly kind: 'add'; readonly ref: string; readonly input: ImportInput }
  | { readonly kind: 'update'; readonly ref: string; readonly id: string; readonly changes: ImportChanges; readonly note: string }
  | { readonly kind: 'status'; readonly ref: string; readonly id: string; readonly input: StatusInput };

/** What a sync would write, how many issues it would add, change or leave as they are, and which it leaves out. */
export interface SyncPlan {
  readonly steps: readonly SyncStep[];
  readonly inserted: number;
  readonly changed: number;
  readonly unchanged: number;
  /** The numbers, lowest first, of the open issues with no task that are neither trusted nor accepted (trust.ts): never their text. */
  readonly leftOut: readonly number[];
}

/** The register's tasks the import of `source` added, by ref. Only that import adds them, one per ref (policy.ts). */
export function importedTasks(tasks: Iterable<Task>, source: ImportSource): Map<string, Task> {
  const byRef = new Map<string, Task>();
  for (const task of tasks) {
    if (task.source === source && task.ref !== null && !byRef.has(task.ref)) {
      byRef.set(task.ref, task);
    }
  }
  return byRef;
}

/**
 * The task holding each issue or pull request ref: the task a tracker's import added for it, else the team's own task
 * that links to it (linkedRefs), the first of a ref winning, so news of an item reaches the session working it however
 * its task came to hold it. An import that is done or dropped gives way to an active team task linking the same ref
 * (finishedImport): a duplicate the team dropped holds nothing.
 */
export function refHolders(tasks: readonly Task[]): Map<string, Task> {
  const held = new Map<string, Task>();
  for (const task of tasks) {
    if (isImportSource(task.source) && task.ref !== null && !held.has(task.ref)) {
      held.set(task.ref, task);
    }
  }
  for (const task of tasks) {
    if (!isTrackerRef(task.ref)) {
      continue;
    }
    const holder = held.get(task.ref);
    if (holder === undefined || (!isImportSource(task.source) && ACTIVE_STATUSES.includes(task.status) && finishedImport(holder))) {
      held.set(task.ref, task);
    }
  }
  return held;
}

/**
 * Whether `task` is one a tracker's import added that the team has done or dropped. Where a team task links the same
 * issue, such a task is a duplicate left behind (an import made before the link, say after a repository moved), so
 * the issue is the team task's.
 */
function finishedImport(task: Task): boolean {
  return isImportSource(task.source) && !ACTIVE_STATUSES.includes(task.status);
}

/**
 * The refs of the team's own tasks that point at an issue on a tracker: each issue the team opened for one of its
 * tasks (issue migrate) is tracked by that task, so no import may add a second task for it. Its text, owner and status
 * stay the team's: the issue holds the public wording, the task the team's own.
 */
export function linkedRefs(tasks: Iterable<Task>): Set<string> {
  const refs = new Set<string>();
  for (const task of tasks) {
    if (!isImportSource(task.source) && isTrackerRef(task.ref)) {
      refs.add(task.ref);
    }
  }
  return refs;
}

/**
 * The writes that bring the register in step with the issues of one place on `tracker` (a repository, a project).
 * An issue a team task links to (`linked`, from linkedRefs) is that task's: nothing is written for it, nor for an
 * import of it the team has done or dropped, so dropping a duplicate is enough to leave the issue to the team task.
 * An open issue with no task is added when it is trusted or accepted (trust.ts), else left out by its number; a
 * closed one with no task is not, as there is nothing left to do. On a task the import added, only the title, the
 * description, the priority and whether it is open follow the tracker: any active status stands for an open issue,
 * and its owner,
 * notes and plans stay the team's. The title and description follow only while the issue is trusted or
 * accepted, so an outsider's edit after the accept stays on the tracker until someone accepts the issue again;
 * the task keeps the text of the last accept, and stays when its issue stops qualifying. An issue at a place the
 * tracker's config does not name has no ref, so it is neither written nor counted. An open issue whose only task the
 * register archived (`archived`, from retired.ts) stays that task's while the tracker has not changed it since the
 * task's last change, as a closed task's issue does (statusChange); changed after, it is added again, the new task's
 * note naming the archived one.
 */
export function planSync(issues: readonly HostIssue[], imported: ReadonlyMap<string, Task>, rules: ImportRules, tracker: ImportTracker, linked: ReadonlySet<string> = new Set(), archived: ReadonlyMap<string, Task> = new Map()): SyncPlan {
  const perIssue = issues.flatMap((issue) => {
    const wanted = issueTask(issue, rules, tracker);
    return wanted === undefined ? [] : [issueSteps(issue, wanted, { imported, linked, archived }, rules, tracker)];
  });
  const count = (known: boolean, writes: boolean): number => perIssue.filter((one) => one.known === known && (one.steps.length > 0) === writes).length;
  return {
    steps: perIssue.flatMap((one) => one.steps),
    inserted: count(false, true),
    changed: count(true, true),
    unchanged: count(true, false),
    leftOut: perIssue.flatMap((one) => one.leftOut ?? []).sort((a, b) => a - b),
  };
}

/** An issue's writes, whether the register already has its task, and its number when the trust rule left it out. */
interface IssueSteps {
  readonly known: boolean;
  readonly steps: readonly SyncStep[];
  readonly leftOut?: number;
}

/** What planSync matches an issue against: the import's tasks and the linked refs of the working set, and the archived holders. */
interface PlanHolders {
  readonly imported: ReadonlyMap<string, Task>;
  readonly linked: ReadonlySet<string>;
  readonly archived: ReadonlyMap<string, Task>;
}

function issueSteps(issue: HostIssue, wanted: IssueTask, holders: PlanHolders, rules: ImportRules, tracker: ImportTracker): IssueSteps {
  const task = holders.imported.get(wanted.ref);
  const followsText = issueTrust(issue, rules.acceptLabel) !== 'untrusted';
  if (holders.linked.has(wanted.ref) && (task === undefined || finishedImport(task))) {
    return { known: true, steps: [] };
  }
  if (task === undefined) {
    const earlier = holders.archived.get(wanted.ref);
    if (earlier !== undefined && !changedSince(issue, earlier.updatedAt)) {
      return { known: true, steps: [] };
    }
    if (wanted.outcome !== 'open') {
      return { known: false, steps: [] };
    }
    if (!followsText) {
      return { known: false, steps: [], leftOut: issue.number };
    }
    const input: ImportInput = {
      title: wanted.title,
      description: wanted.description,
      owner: wanted.owner,
      ref: wanted.ref,
      priority: wanted.priority,
      ...(wanted.design ? { type: 'design' } : {}),
      ...(earlier === undefined ? {} : { note: `follows ${earlier.id}, archived ${earlier.status}: the issue changed on ${tracker.name} after that task's last change` }),
    };
    return { known: false, steps: [{ kind: 'add', ref: wanted.ref, input }] };
  }
  const steps: SyncStep[] = [];
  const changes = fieldChanges(task, wanted, followsText);
  const names = Object.keys(changes);
  if (names.length > 0) {
    steps.push({ kind: 'update', ref: wanted.ref, id: task.id, changes, note: `${namesText(names)} as on ${tracker.name}` });
  }
  const status = statusChange(task, wanted, issue, tracker);
  if (status !== undefined) {
    steps.push({ kind: 'status', ref: wanted.ref, id: task.id, input: status });
  }
  return { known: true, steps };
}

/** The field names a sync's note lists: `title`, `title and priority`, `title, description and priority`. */
function namesText(names: readonly string[]): string {
  const last = names.at(-1) ?? '';
  return names.length < 2 ? last : `${names.slice(0, -1).join(', ')} and ${last}`;
}

/**
 * The priority the issue now gives, and with `followsText` its title and description, where they differ from the
 * task's. The description is judged by holdsDescription, as the snapshot's task lines leave descriptions out: a plain
 * comparison would see every such task as changed and write its body again at each sync. A design label marks a task
 * of no type a design task; a type the team gave stands, and a label taken off unmarks nothing, as a maintainer takes
 * it off once the design is agreed while its task still carries the work.
 */
function fieldChanges(task: Task, wanted: IssueTask, followsText: boolean): ImportChanges {
  return {
    ...(!followsText || task.title === wanted.title ? {} : { title: wanted.title }),
    ...(!followsText || holdsDescription(task, wanted.description) ? {} : { description: wanted.description }),
    ...(task.priority === wanted.priority ? {} : { priority: wanted.priority }),
    ...(wanted.design && task.type === null ? { type: 'design' } : {}),
  };
}

/**
 * The status the issue calls for, when the task is not in it: an active status counts as open. A task set done or
 * dropped while its issue is open goes back to open only once the tracker changed the issue after that, as reopening
 * it does, so the team's own close of an issue still open on the tracker stands.
 */
function statusChange(task: Task, wanted: IssueTask, issue: HostIssue, tracker: ImportTracker): StatusInput | undefined {
  switch (wanted.outcome) {
    case 'open':
      return ACTIVE_STATUSES.includes(task.status) || !changedSince(issue, task.statusAt) ? undefined : { status: 'open', note: `open on ${tracker.name}, changed there since this task closed` };
    case 'done': {
      if (task.status === 'done') {
        return undefined;
      }
      const page = tracker.pageOf(issue);
      return { status: 'done', note: closedNote(issue.stateReason, tracker.name), ...(page === undefined ? {} : { evidence: page }) };
    }
    case 'dropped':
      return task.status === 'dropped' ? undefined : { status: 'dropped', note: closedNote(issue.stateReason, tracker.name) };
  }
}

/** Whether the tracker changed the issue after `at`; an issue read with no time counts as unchanged. */
function changedSince(issue: HostIssue, at: string): boolean {
  return issue.updatedAt !== undefined && Date.parse(issue.updatedAt) > Date.parse(at);
}

/** The note on a closed issue's task: how its tracker, `trackerName`, closed it, when it is a reason CLOSE_REASONS names. */
export function closedNote(stateReason: string, trackerName: string): string {
  const reason = CLOSE_REASONS.get(stateReason.toUpperCase());
  return reason === undefined ? `closed on ${trackerName}` : `closed on ${trackerName} as ${reason}`;
}
