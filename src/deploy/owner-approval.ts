import { readSubject } from '../changes/subject.ts';
import type { MergeGit } from '../merge/git.ts';
import { ownerApprovalVerdict, type ApprovedTask, type CarryRule, type OwnerApprovalPorts, type OwnerApprovalSetup } from '../merge/owner-approval.ts';
import { named, type WorkCommit } from '../merge/work-commits.ts';

/**
 * The owner-approval check of a deploy's pulled range (T6041, T5900 S3b; the rule is in the task's design note): a
 * deploy names no task, so each commit answers to the tasks its subject names. While the owner proof is not off, each
 * such task the register has is weighed as merge weighs a branch's (ownerApprovalVerdict), under deploy's carry rule
 * ({@link deployCarry}). A commit naming no task the register has is not weighed, as at merge, and is counted so the
 * deploy can say how many no approval covered.
 */

export type DeployApprovalGit = Pick<MergeGit, 'workCommits' | 'mergeBase' | 'isAncestor'>;

export interface DeployApprovalPorts {
  readonly git: DeployApprovalGit;
  /** The register's task by id; undefined when it has none. */
  taskOf(id: string): Promise<ApprovedTask | undefined>;
  readonly ownerProof: OwnerApprovalPorts;
}

/** A range a deploy would pull: the main checkout's HEAD up to the target it checked. */
export interface ApprovalRange {
  readonly main: string;
  readonly head: string;
  readonly target: string;
}

/** A task the owner's proved approval let through, and the key that signed it. */
export interface ProvedTask {
  readonly task: string;
  readonly keyId: string;
}

export type DeployApprovalVerdict =
  | { readonly kind: 'off' }
  | { readonly kind: 'clear'; readonly proved: readonly ProvedTask[]; readonly unweighed: number }
  | { readonly kind: 'refused'; readonly reason: string };

const short = (sha: string): string => sha.slice(0, 9);

/**
 * Deploy's carry rule for one task's commits in the range: each must be the owner's approved work. When the approved
 * commit `A` is on the target, each must be an ancestor of `A` (what the owner approved, merged as it was). Else `A`
 * landed under new shas (a rebase merge): each commit's patch must be among `A`'s own work over its merge base with the
 * target. A merge commit shows no patch of its own, so it never carries there; a range git cannot read never does.
 */
export const deployCarry =
  (git: DeployApprovalGit, range: ApprovalRange, commits: readonly WorkCommit[]): CarryRule =>
  async (approved) => {
    const { main, target } = range;
    if (git.isAncestor(main, approved, target)) {
      const outside = commits.filter((commit) => !git.isAncestor(main, commit.sha, approved));
      return outside.length === 0 ? undefined : `${outside.map(named).join(', ')} ${outside.length === 1 ? 'is' : 'are'} not in the approved ${short(approved)}`;
    }
    const base = git.mergeBase(main, approved, target);
    const approvedWork = base === undefined ? undefined : git.workCommits(main, base, approved);
    if (base === undefined || approvedWork === undefined) {
      return `git could not read the work of the approved ${short(approved)} over ${short(target)}`;
    }
    const patches = new Set(approvedWork.filter((commit) => !commit.merge).map((commit) => commit.patch));
    const outside = commits.filter((commit) => commit.merge || !patches.has(commit.patch));
    return outside.length === 0 ? undefined : `${outside.map(named).join(', ')} ${outside.length === 1 ? 'carries' : 'carry'} no patch of the approved ${short(approved)}`;
  };

/** The range's commits by each task id their subjects name, in first-seen order. */
function commitsByTask(commits: readonly WorkCommit[]): ReadonlyMap<string, readonly WorkCommit[]> {
  const byTask = new Map<string, WorkCommit[]>();
  for (const commit of commits) {
    for (const id of readSubject(commit.subject).taskIds) {
      byTask.set(id, [...(byTask.get(id) ?? []), commit]);
    }
  }
  return byTask;
}

/** Whether the owner's approval holds for every task the range's commits name (see the module comment). */
export async function deployApprovalVerdict(setup: OwnerApprovalSetup, ports: DeployApprovalPorts, range: ApprovalRange): Promise<DeployApprovalVerdict> {
  if (setup.state.kind === 'off') return { kind: 'off' };
  const { main, head, target } = range;
  const commits = ports.git.workCommits(main, head, target);
  if (commits === undefined) {
    return { kind: 'refused', reason: `git could not read the work of ${short(head)}..${short(target)}, so the owner approval of its tasks cannot be weighed` };
  }
  const weighed = new Set<string>();
  const proved: ProvedTask[] = [];
  for (const [id, own] of commitsByTask(commits)) {
    const task = await ports.taskOf(id);
    if (task === undefined) continue;
    for (const commit of own) weighed.add(commit.sha);
    const verdict = await ownerApprovalVerdict(setup, ports.ownerProof, task, deployCarry(ports.git, range, own));
    if (verdict.kind === 'refused') {
      return { kind: 'refused', reason: `owner approval of ${id} does not hold for ${short(head)}..${short(target)}: ${verdict.reason}` };
    }
    if (verdict.kind === 'proved') proved.push({ task: id, keyId: verdict.keyId });
  }
  return { kind: 'clear', proved, unweighed: commits.filter((commit) => !weighed.has(commit.sha)).length };
}
