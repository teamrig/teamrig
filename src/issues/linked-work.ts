/**
 * Linked work (T3316): every change that reaches a main branch names a work item of the team's tracker. A team's own
 * branch reaches it through its task: the branch names the task (branchTaskOf), and the task's ref names the item.
 * This holds the one check every door runs on a branch (the merge gate, the ship tool, `teamrig pr linked`), what it
 * finds, and the two lines each door prints for it. A live read that fails, a tracker that cannot be built, or a
 * register that does not read, is its own verdict and never a pass: under `refuse` it refuses.
 */

import { linkedWorkPattern, type LinkedWorkConfig, type LinkedWorkMode } from '../config/types.ts';
import type { Task } from '../register/fold.ts';
import { isLocalRef } from '../register/model.ts';
import { branchTaskOf } from '../worktree/owner.ts';
import type { IssueTarget, Tracker } from './host.ts';
import { bareRef } from './ref.ts';

/** What the check finds for one branch: its work item, or what is missing and where. */
export type LinkedWorkVerdict =
  | { readonly kind: 'linked'; readonly task: string; readonly item: string }
  | { readonly kind: 'off' }
  | { readonly kind: 'no-task'; readonly branch: string }
  | { readonly kind: 'unknown-task'; readonly branch: string; readonly task: string }
  | { readonly kind: 'unread'; readonly branch: string; readonly reason: string }
  | { readonly kind: 'no-tracker'; readonly branch: string; readonly connector: string; readonly reason: string }
  | { readonly kind: 'no-item'; readonly branch: string; readonly task: string; readonly tracker: string; readonly places: readonly string[] }
  | { readonly kind: 'kept-local'; readonly branch: string; readonly task: string }
  | { readonly kind: 'other-place'; readonly task: string; readonly item: string; readonly tracker: string; readonly places: readonly string[] }
  | { readonly kind: 'not-issue'; readonly task: string; readonly item: string }
  | { readonly kind: 'missing'; readonly task: string; readonly item: string; readonly tracker: string }
  | { readonly kind: 'failed'; readonly branch: string; readonly item: string; readonly tracker: string; readonly reason: string }
  | { readonly kind: 'no-ref'; readonly branch: string; readonly task: string }
  | { readonly kind: 'pattern-mismatch'; readonly task: string; readonly ref: string; readonly pattern: string };

/** The register as the check reads it: every task by id, or why it could not be read. */
export type RegisterRead =
  | { readonly kind: 'read'; readonly tasks: ReadonlyMap<string, Pick<Task, 'ref'>> }
  | { readonly kind: 'unread'; readonly reason: string };

/** A connector's tracker as the check reads an item through it. */
export interface ItemTracker {
  /** Its name as a person reads it in a refusal. */
  readonly name: string;
  /** The places whose issues are the team's own, in the form an issue's `repo` has. */
  readonly places: readonly string[];
  /**
   * The issue a ref names, in a place the config does not list too where the tracker can tell one: `places` decides
   * after the read, so a ref written before a rename still finds its issue.
   */
  readonly parseRef: (ref: string) => IssueTarget | undefined;
  /** The one live read: a single issue. */
  readonly issues: Pick<Tracker, 'thread'>;
}

/** The tracker of a connector, or why it could not be built. */
export type TrackerBuild = { readonly kind: 'built'; readonly tracker: ItemTracker } | { readonly kind: 'broken'; readonly reason: string };

/** What one branch is checked against: the team's block, its register and how the connector's tracker is built. */
export interface BranchCheck {
  readonly branch: string;
  readonly config: LinkedWorkConfig;
  readonly register: RegisterRead;
  /** Called only for a `connector` tracker, once the task is known, so no other check loads a connector. */
  readonly trackerOf: (connector: string) => Promise<TrackerBuild>;
}

/** What a door does with a verdict. */
export type LinkedWorkOutcome = 'pass' | 'warn' | 'refuse';

/**
 * The mode the doors act on: the team's, or `warn` while it sets none, so a team that never chose is told about each
 * change with no item and is never refused for it until its owner sets `refuse`.
 */
export function linkedWorkMode(config: Pick<LinkedWorkConfig, 'mode'>): LinkedWorkMode {
  return config.mode ?? 'warn';
}

/** Checks one branch: under `mode: off` it reads nothing. */
export async function checkBranch(check: BranchCheck): Promise<LinkedWorkVerdict> {
  const { branch, config, register } = check;
  if (linkedWorkMode(config) === 'off') {
    return { kind: 'off' };
  }
  const id = branchTaskOf(branch);
  if (id === undefined) {
    return { kind: 'no-task', branch };
  }
  if (register.kind === 'unread') {
    return { kind: 'unread', branch, reason: register.reason };
  }
  const task = register.tasks.get(id);
  if (task === undefined) {
    return { kind: 'unknown-task', branch, task: id };
  }
  switch (config.tracker) {
    case 'register':
      return { kind: 'linked', task: id, item: id };
    case 'connector':
      return connectorItem(check, id, task, config.connector);
    case 'pattern':
      return patternItem(branch, id, task, config.pattern);
  }
}

/** The task's issue, read live: it must be an issue, not a pull request, that lives in one of the tracker's places now. */
async function connectorItem(check: BranchCheck, id: string, task: Pick<Task, 'ref'>, connector: string): Promise<LinkedWorkVerdict> {
  const { branch } = check;
  const build = await check.trackerOf(connector);
  if (build.kind === 'broken') {
    return { kind: 'no-tracker', branch, connector, reason: build.reason };
  }
  const { name: tracker, places, parseRef, issues } = build.tracker;
  const ref = task.ref ?? '';
  const target = parseRef(ref);
  if (target === undefined) {
    if (isLocalRef(task.ref)) {
      return { kind: 'kept-local', branch, task: id };
    }
    return { kind: 'no-item', branch, task: id, tracker, places };
  }
  const item = bareRef(ref);
  const read = await issues.thread(target);
  switch (read.kind) {
    case 'missing':
      return { kind: 'missing', task: id, item, tracker };
    case 'failed':
      return { kind: 'failed', branch, item, tracker, reason: read.reason };
    case 'read':
      break;
  }
  if (read.thread.pull) {
    return { kind: 'not-issue', task: id, item };
  }
  // A rename or a move makes the place that serves the issue differ from the ref's.
  return places.includes(read.thread.repo ?? target.repo) ? { kind: 'linked', task: id, item } : { kind: 'other-place', task: id, item, tracker, places };
}

/** The task's ref, matched whole against the team's pattern: never read live. A local mark is no id, whatever the pattern takes. */
function patternItem(branch: string, id: string, task: Pick<Task, 'ref'>, pattern: string): LinkedWorkVerdict {
  if (task.ref === null || task.ref === '') {
    return { kind: 'no-ref', branch, task: id };
  }
  if (isLocalRef(task.ref)) {
    return { kind: 'kept-local', branch, task: id };
  }
  return linkedWorkPattern(pattern).test(task.ref) ? { kind: 'linked', task: id, item: task.ref } : { kind: 'pattern-mismatch', task: id, ref: task.ref, pattern };
}

/** What a door does with `verdict` under `mode`: a found item, and `off`, pass; anything else warns or refuses. */
export function outcomeOf(verdict: LinkedWorkVerdict, mode: LinkedWorkMode): LinkedWorkOutcome {
  if (verdict.kind === 'linked' || verdict.kind === 'off' || mode === 'off') {
    return 'pass';
  }
  return mode;
}

/**
 * How `teamrig issue open` gives a task its issue, which each refusal of a missing or wrong issue names: with `--replace`
 * when the task's ref names an issue already, as the command refuses to replace one without it.
 */
function openFix(task: string, replace: boolean): string {
  return `Give it one: \`teamrig issue open ${task} --title <title> --body-file <file>${replace ? ' --replace' : ''}\`. Then merge again.`;
}

function setRefFix(task: string): string {
  return `Set its ref to the tracker's id: \`teamrig update ${task} --ref <id>\`. Then merge again.`;
}

function placesText(tracker: string, places: readonly string[]): string {
  return places.length === 0 ? `${tracker} (the config lists no place of it)` : places.join(', ');
}

/**
 * The two lines a door prints for a verdict that is not a pass: what is wrong, then the fix. Under `warn` a door
 * prints the same lines after `WARN`. Undefined for a pass.
 */
export function verdictLines(verdict: LinkedWorkVerdict): readonly [string, string] | undefined {
  switch (verdict.kind) {
    case 'linked':
    case 'off':
      return undefined;
    case 'no-task':
      return [
        `\`${verdict.branch}\` names no task (a \`t<id>-\` part, as \`teamrig worktree add --task\` names it), so linked work cannot clear it.`,
        "Cut the work on a task's branch, or set `linkedWork.mode: warn`.",
      ];
    case 'unknown-task':
      return [`\`${verdict.branch}\` names ${verdict.task}, which the register does not hold, so linked work cannot clear it.`, "Cut the work on a task's branch: `teamrig worktree add --task <id>`."];
    case 'unread':
      return [`could not read the register (${verdict.reason}), so linked work cannot clear \`${verdict.branch}\`.`, 'Merge again once the register reads.'];
    case 'no-tracker':
      return [`could not load the tracker \`${verdict.connector}\` (${verdict.reason}), so linked work cannot clear \`${verdict.branch}\`.`, 'Fix `linkedWork.tracker` or the settings of that connector. Then merge again.'];
    case 'no-item':
      return [`${verdict.task}, the task of \`${verdict.branch}\`, names no issue of ${placesText(verdict.tracker, verdict.places)}.`, openFix(verdict.task, false)];
    case 'kept-local':
      // The mark may guard a security hole, so the fix never names the command that opens a public issue.
      return [
        `${verdict.task}, the task of \`${verdict.branch}\`, is kept off the tracker on purpose, so linked work cannot clear it.`,
        'Open nothing public for it: its leader decides how this change goes on.',
      ];
    case 'other-place':
      return [`\`${verdict.item}\`, the ref of ${verdict.task}, is not an issue of ${placesText(verdict.tracker, verdict.places)}.`, openFix(verdict.task, true)];
    case 'not-issue':
      return [`\`${verdict.item}\`, the ref of ${verdict.task}, is a pull request, not an issue.`, openFix(verdict.task, true)];
    case 'missing':
      return [`\`${verdict.item}\`, the ref of ${verdict.task}, was not found on ${verdict.tracker}.`, openFix(verdict.task, true)];
    case 'failed':
      return [
        `could not read \`${verdict.item}\` on ${verdict.tracker} (${verdict.reason}), so linked work cannot clear \`${verdict.branch}\`.`,
        `Merge again once ${verdict.tracker} answers.`,
      ];
    case 'no-ref':
      return [`${verdict.task}, the task of \`${verdict.branch}\`, names no work item of the tracker.`, setRefFix(verdict.task)];
    case 'pattern-mismatch':
      return [`${verdict.task}'s ref \`${verdict.ref}\` does not match \`linkedWork.pattern\` \`${verdict.pattern}\`.`, setRefFix(verdict.task)];
  }
}
