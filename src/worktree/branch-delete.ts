import { dirname } from 'node:path';
import { errorMessage } from '../core/guards.ts';
import type { WorktreeFiles } from './files.ts';
import type { WorktreeGit } from './git.ts';

/**
 * Deleting a branch proven on its base, shared by `teamrig worktree remove --delete-branch` and `teamrig branch prune`:
 * a branch on its base by subject alone, as a rebase merge that changed its patch leaves it (T5506), is saved as a git
 * bundle first, and one whose save fails is kept.
 */

/** A branch to delete. */
export interface PlannedBranch {
  readonly name: string;
  /** The branch that holds every commit of it, by patch, or by subject when `bundle` is set. */
  readonly base: string;
  /** The file the branch is bundled to before its delete; set only when a commit of it is on `base` by subject alone. */
  readonly bundle?: string;
}

/** The bundle file a branch is saved to: its name made safe for a file name on every system, then its tip, so two saves never clash. */
export function bundleName(branch: string, tip: string): string {
  return `${branch.replaceAll(/[^A-Za-z0-9._-]/g, '-')}-${tip.slice(0, 7)}.bundle`;
}

/** The line telling a branch's delete, or with `would ` its dry run. */
export function branchLine(branch: PlannedBranch, would: '' | 'would '): string {
  if (branch.bundle === undefined) {
    return `${would}${would === '' ? 'deleted' : 'delete'} branch ${branch.name}: every commit of it is on ${branch.base}`;
  }
  const save = would === '' ? `saved branch ${branch.name} to ${branch.bundle}, then deleted it` : `would save branch ${branch.name} to ${branch.bundle}, then delete it`;
  return `${save}: each of its commits is on ${branch.base} by subject (a rebase merge changed its patch)`;
}

/**
 * Deletes `branch`, run in `mainDir`, bundling it first when it is on its base by subject alone: why it failed, the
 * branch kept when its save failed, else undefined.
 */
export async function deleteLandedBranch(ports: { readonly git: WorktreeGit; readonly files: WorktreeFiles }, mainDir: string, branch: PlannedBranch): Promise<string | undefined> {
  if (branch.bundle !== undefined) {
    try {
      await ports.files.makeFolder(dirname(branch.bundle));
    } catch (error) {
      return `cannot make ${dirname(branch.bundle)} to save ${branch.name} in: ${errorMessage(error)}; the branch is kept`;
    }
    const saved = ports.git.bundle(mainDir, branch.name, branch.base, branch.bundle);
    if (!saved.ok) {
      return `cannot save ${branch.name} to ${branch.bundle}: ${saved.reason}; the branch is kept`;
    }
  }
  const deleted = ports.git.deleteBranch(mainDir, branch.name);
  return deleted.ok ? undefined : `git branch -D ${branch.name}: ${deleted.reason}`;
}
