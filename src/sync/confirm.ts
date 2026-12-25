import { targetText, type IssueReads } from '../issues/host.ts';
import type { HostIssue } from '../issues/issue.ts';
import type { SyncPlan } from './plan.ts';
import type { IssueRefOf } from './scope.ts';
import { issueTrust } from './trust.ts';

/**
 * An accepted issue read alone before its text is used (T7793): a list shares one answer among many issues, so the
 * label and title history an accept is judged on (trust.ts) comes from the issue's own read.
 */

/** One issue as its own read gave it, or, when that read did not give it, as one nobody accepted, with why. */
export type Confirmation =
  | { readonly kind: 'confirmed'; readonly issue: HostIssue }
  | { readonly kind: 'unconfirmed'; readonly issue: HostIssue; readonly reason: string };

/** Reads `issue` alone. A failed read, or an answer for another issue, leaves it with no label history, so it is not accepted. */
export async function confirmIssue(reads: IssueReads, issue: HostIssue): Promise<Confirmation> {
  const read = await reads.issueRead({ repo: issue.repo, number: issue.number });
  if (read.kind === 'failed') {
    return unconfirmed(issue, read.reason);
  }
  if (read.issue.repo.toLowerCase() !== issue.repo.toLowerCase() || read.issue.number !== issue.number) {
    return unconfirmed(issue, `the read of ${targetText(issue)} answered ${targetText(read.issue)}`);
  }
  return { kind: 'confirmed', issue: { ...read.issue, repo: issue.repo } };
}

function unconfirmed(issue: HostIssue, reason: string): Confirmation {
  return { kind: 'unconfirmed', issue: { ...issue, labelEvents: [] }, reason };
}

/** What a plan is confirmed with: the tracker's read of one issue (none: the plan stands as made), the label and the refs. */
export interface ConfirmRun {
  readonly reads: IssueReads | undefined;
  readonly acceptLabel: string;
  readonly refOf: IssueRefOf;
}

/** The plan to write, and why each accepted issue that could not be read alone was not, in the order they were read. */
export interface ConfirmedPlan<Planned> {
  readonly planned: Planned;
  readonly unconfirmed: readonly string[];
}

/**
 * Plans `issues` with `planOf`, reads alone each accepted issue whose title or description the plan would write, and
 * plans again on what those reads gave, until none is left to read: so no accepted issue's text is written without
 * its own read, and only issues the caps let through cost one. Each round reads at least one more issue, so it ends.
 */
export async function planConfirmed<Planned extends { readonly plan: SyncPlan }>(run: ConfirmRun, issues: readonly HostIssue[], planOf: (issues: readonly HostIssue[]) => Planned): Promise<ConfirmedPlan<Planned>> {
  const own = new Map<string, HostIssue>();
  const reasons: string[] = [];
  let current = issues;
  for (;;) {
    const planned = planOf(current);
    const { reads } = run;
    const taken = textRefs(planned.plan);
    const waiting = current.flatMap((issue) => {
      const ref = run.refOf(issue);
      return ref !== undefined && taken.has(ref) && !own.has(ref) && issueTrust(issue, run.acceptLabel) === 'accepted' ? [{ ref, issue }] : [];
    });
    if (reads === undefined || waiting.length === 0) {
      return { planned, unconfirmed: reasons };
    }
    for (const { ref, issue } of waiting) {
      const answer = await confirmIssue(reads, issue);
      own.set(ref, answer.issue);
      if (answer.kind === 'unconfirmed') {
        reasons.push(answer.reason);
      }
    }
    current = current.map((issue) => own.get(run.refOf(issue) ?? '') ?? issue);
  }
}

/** The refs whose title or description `plan` writes: each add, and each update that changes either. */
function textRefs(plan: SyncPlan): ReadonlySet<string> {
  return new Set(plan.steps.flatMap((step) => (step.kind === 'add' || (step.kind === 'update' && (step.changes.title !== undefined || step.changes.description !== undefined)) ? [step.ref] : [])));
}
