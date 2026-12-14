import type { DeliveryConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import { teamPlace } from '../delivery/places.ts';
import type { WorktreeGit } from '../worktree/git.ts';
import { leftoverCount } from '../worktree/prune.ts';
import type { UnownedWarning } from './unowned.ts';

/** The remote whose branches count, as `branch prune` reads them. */
const REMOTE = 'origin';

/** What BRANCH-LEFTOVER reads: the team's repositories, its protected branches, and the count past which it flags. */
export interface LeftoverCheck {
  readonly repos: DeliveryConfig['repos'];
  readonly protectedBranches: readonly string[];
  /** [register.check.leftoverBranches]; 0 turns the flag off. */
  readonly limit: number;
}

/**
 * BRANCH-LEFTOVER (T6932), for `check`: a repository in `delivery.repos` with more than [register.check.leftoverBranches]
 * branches, local and on origin as last fetched, that look landed on its base (worktree/prune.ts leftoverCount), with
 * the command that lists and deletes them. A branch left after its work landed is no one session's, so it goes to the
 * lead. Its key names the repository, so the lead is told once while it stands, however the count moves. A repository
 * git cannot read is SECRET-HOOK's to name.
 */
export function leftoverBranchWarnings(git: WorktreeGit, paths: Pick<TeamPaths, 'home'>, check: LeftoverCheck): UnownedWarning[] {
  if (check.limit === 0) {
    return [];
  }
  return Object.entries(check.repos).flatMap(([name, repo]) => {
    const mainDir = teamPlace(paths, repo.mainCheckout);
    const found = leftoverCount(git, mainDir, check.protectedBranches, REMOTE);
    if (found === undefined || found.count <= check.limit) {
      return [];
    }
    const text =
      `BRANCH-LEFTOVER ${name} (${mainDir}) has ${String(found.count)} branches, local and on ${REMOTE} as last fetched, that look landed on ${found.base}, ` +
      `past ${String(check.limit)} [register.check.leftoverBranches]: teamrig branch prune --repo ${name} lists them, and with --yes deletes those it proves landed`;
    return [{ key: `branch-leftover ${name}`, source: 'the leftover branch check [register.check.leftoverBranches]', text }];
  });
}
