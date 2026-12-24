import { basename } from 'node:path';
import { errorMessage } from '../core/guards.ts';
import { branchTaskOf, folderTaskOf } from './branch-task.ts';
import type { WorktreeEntry } from './git.ts';
import { carryOut, planRemoval, type RemovalPlan, type WorktreePorts } from './remove.ts';

/**
 * `teamrig worktree prune`: remove a session's own worktrees whose task is finished and whose work is on the base
 * (T5570). `teamrig branch prune` keeps every branch a worktree has checked out, so without this each finished task
 * leaves a folder and its branch for good.
 *
 * The register sorts the worktrees first: git is asked only about the caller's own ones for finished tasks, as a
 * repository can hold hundreds. The task's status must count because a worktree just added has no commit off the base,
 * so git alone would call it landed. Each one then passes every check of `teamrig worktree remove` (remove.ts), with its
 * branch deleted only when the base holds each commit of it by ancestry or by patch. A subject alone proves nothing (the
 * lead, 12-01), so no folder to save a branch in is given and such a worktree is kept, to remove by hand.
 */

/** A task as prune reads it. */
export interface PruneTask {
  readonly owner: string;
  /** Whether its work is over: verifying, done or dropped. */
  readonly finished: boolean;
}

export interface WorktreePruneRequest {
  /** The main checkout of the repository, where git lists the worktrees. */
  readonly mainDir: string;
  readonly cwd: string;
  /** The branch work lands on, for a worktree on a branch; default the one `origin/HEAD` names. */
  readonly base: string | undefined;
  /** The session whose worktrees go: its own only, never those of the sessions it leads. */
  readonly caller: string;
  /** The register's task of an id; undefined for one it lacks. */
  readonly taskOf: (id: string) => PruneTask | undefined;
}

/** One of the caller's worktrees whose task is finished. */
export interface PruneCandidate {
  readonly path: string;
  readonly task: string;
  readonly branch: string | undefined;
}

/** The linked worktrees of a repository by what the register says of them. */
export interface SortedWorktrees {
  readonly candidates: readonly PruneCandidate[];
  /** The caller's worktrees whose task goes on. */
  readonly unfinished: number;
  /** The worktrees of tasks other sessions own. */
  readonly others: number;
  /** The worktrees that name no task, or one the register lacks. */
  readonly unnamed: number;
}

/** What a prune came to; `removed` counts what a dry run would remove. */
export interface WorktreePruneResult {
  readonly sorted: SortedWorktrees;
  readonly removed: number;
  readonly kept: number;
  readonly failed: number;
}

export type WorktreePruneEnd = { readonly kind: 'pruned'; readonly result: WorktreePruneResult } | { readonly kind: 'refused'; readonly reason: string };

/** Sorts the linked worktrees by the task each is for: the one its branch names, or on a detached HEAD its folder. */
export function sortWorktrees(linked: readonly WorktreeEntry[], { caller, taskOf }: Pick<WorktreePruneRequest, 'caller' | 'taskOf'>): SortedWorktrees {
  const candidates: PruneCandidate[] = [];
  let unfinished = 0;
  let others = 0;
  let unnamed = 0;
  for (const { path, branch } of linked) {
    const id = branch === undefined ? folderTaskOf(basename(path)) : branchTaskOf(branch);
    const task = id === undefined ? undefined : taskOf(id);
    if (id === undefined || task === undefined) {
      unnamed += 1;
    } else if (task.owner !== caller) {
      others += 1;
    } else if (!task.finished) {
      unfinished += 1;
    } else {
      candidates.push({ path, task: id, branch });
    }
  }
  return { candidates, unfinished, others, unnamed };
}

/** The plan that removes a candidate, or why it is kept. */
async function judge({ path, branch }: PruneCandidate, request: WorktreePruneRequest, ports: WorktreePorts): Promise<RemovalPlan | string> {
  const { cwd, base } = request;
  const decision = await planRemoval({ path, cwd, deleteBranch: branch !== undefined, base, worktreeFolders: [] }, ports);
  switch (decision.kind) {
    case 'refused':
      return decision.reason;
    case 'leftover':
      return 'git no longer lists it';
    case 'ready':
      break;
  }
  const { plan } = decision;
  if (plan.onBranch !== branch) {
    return 'what it has checked out changed during this run';
  }
  if (branch === undefined && plan.mergedInto === undefined) {
    return 'it is on no branch, and git does not show every commit of its HEAD on the default branch (as of the last fetch)';
  }
  return plan;
}

/** The line a dry run prints for a worktree that would go. */
function removalLine({ path, task }: PruneCandidate, { branch, mergedInto }: RemovalPlan): string {
  return branch === undefined
    ? `would remove ${path} (${task}): on no branch, every commit of its HEAD is on ${mergedInto ?? 'the default branch'}`
    : `would remove ${path} (${task}) and its branch ${branch.name}: every commit of it is on ${branch.base}`;
}

/**
 * Judges each candidate and, with `apply`, removes it right after, so no check is older than the removal it allows. Each
 * one kept is told with its reason. One that fails is told and the rest go on.
 */
export async function pruneWorktrees(request: WorktreePruneRequest, ports: WorktreePorts, apply: boolean, tell: (line: string) => void): Promise<WorktreePruneEnd> {
  const listed = ports.git.worktrees(request.mainDir);
  if (listed === undefined) {
    return { kind: 'refused', reason: `git cannot list the worktrees of ${request.mainDir}` };
  }
  // git lists the main checkout first.
  const sorted = sortWorktrees(listed.slice(1), request);
  let removed = 0;
  let kept = 0;
  let failed = 0;
  for (const candidate of sorted.candidates) {
    try {
      const plan = await judge(candidate, request, ports);
      if (typeof plan === 'string') {
        kept += 1;
        tell(`kept ${candidate.path} (${candidate.task}): ${plan}`);
        continue;
      }
      if (plan.unchecked !== undefined) {
        tell(`NOTE ${plan.unchecked}`);
      }
      if (apply) {
        await carryOut(plan, ports, tell);
      } else {
        tell(removalLine(candidate, plan));
      }
      removed += 1;
    } catch (error) {
      failed += 1;
      tell(`failed ${candidate.path} (${candidate.task}): ${errorMessage(error)}`);
    }
  }
  return { kind: 'pruned', result: { sorted, removed, kept, failed } };
}

/** The counts of a prune, on one line. */
export function worktreePruneSummary({ sorted, removed, kept }: WorktreePruneResult, applied: boolean): string {
  const { unfinished, others, unnamed } = sorted;
  return `worktrees: ${removed} ${applied ? 'removed' : 'to remove'}, ${kept} of finished tasks kept; left alone: ${unfinished} of your unfinished tasks, ${others} of other sessions, ${unnamed} naming no task`;
}
