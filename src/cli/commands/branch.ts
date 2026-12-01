import { join } from 'node:path';
import { applyPrune, describePrune, planPrune, pruneSummary } from '../../worktree/prune.ts';
import type { ParsedArgs } from '../args.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { repoAt, teamAt } from '../team-repos.ts';

/**
 * `branch prune [--repo <name>] [--base <ref>] [--yes]`: deletes the local branches whose work is on the base
 * (worktree/prune.ts, T4636). A dry run by default: it lists each branch it would delete and the counts, changing
 * nothing; `--yes` deletes them. A branch whose commits the base took again under the same subject and patch, as a
 * rebase merge leaves it, is saved as a git bundle in the team's state archive first; outside a team it is kept. The
 * base, a branch checked out in any worktree, one with a commit the base lacks, and one on the base by subject but not
 * by patch are always kept. REFUSED, exit 2, when git cannot
 * list the branches and history; FAILED, exit 1, when any delete failed, the rest carried out.
 */
export async function prune(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const team = await teamAt(runtime);
  const { mainDir } = repoAt(args.flags.get('repo'), runtime, team);
  // A branch the base took again by subject and patch is saved to the team's state archive first (T5506).
  const branchArchive = team === undefined ? {} : { branchArchive: join(team.kit.paths.archive, 'branches') };
  const decision = planPrune(runtime.worktrees.git, { mainDir, base: args.flags.get('base'), ...branchArchive });
  if (decision.kind === 'refused') {
    throw new RefusedError(decision.reason);
  }
  const { plan } = decision;
  if (!args.switches.has('yes')) {
    for (const line of describePrune(plan)) {
      runtime.out.stdout(line);
    }
    runtime.out.stdout(pruneSummary(plan, false));
    runtime.out.stdout('dry run: nothing changed; give --yes to delete them');
    return EXIT.ok;
  }
  const failed = await applyPrune(plan, runtime.worktrees, (line) => runtime.out.stdout(line));
  if (failed > 0) {
    runtime.out.stdout(`FAILED ${failed} of ${plan.deletions.length} branch(es) not deleted; the rest carried out`);
    return EXIT.failed;
  }
  runtime.out.stdout(`OK ${pruneSummary(plan, true)}`);
  return EXIT.ok;
}
