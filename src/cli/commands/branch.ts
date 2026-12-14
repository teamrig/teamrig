import { join } from 'node:path';
import { applyPrune, applyRemotePrune, describePrune, describeRemotePrune, planPrune, planRemotePrune, pruneSummary, remoteSummary, type RemoteDecision } from '../../worktree/prune.ts';
import type { ParsedArgs } from '../args.ts';
import { pullLookupOf } from '../branch-pulls.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { repoAt, teamAt, type TeamAt } from '../team-repos.ts';

/** The remote whose branches prune reads: the one origin/HEAD names the base on. */
const REMOTE = 'origin';

/**
 * `branch prune [--repo <name>] [--base <ref>] [--yes]`: deletes the branches whose work is on the base, local
 * (worktree/prune.ts, T4636) and on origin (T6932). A dry run by default: it lists each branch it would delete and the
 * counts, changing nothing but origin's remote-tracking refs, which it fetches; `--yes` deletes them. A branch whose
 * commits the base took again under the same subject and patch, as a rebase merge leaves it, is saved as a git bundle
 * in the team's state archive first; outside a team it is kept. The base, a branch checked out in any worktree, one
 * with a commit the base lacks, and one on the base by subject but not by patch are always kept. On origin a branch
 * whose pull request merged or closed goes too, saved first, and the team's protected branches and any branch heading
 * an open pull request stay; while the code host cannot read the pull requests, every branch there stays. A repository
 * with no origin prunes its local branches alone. REFUSED, exit 2, when git cannot list the local branches and
 * history; FAILED, exit 1, when any delete failed, the rest carried out.
 */
export async function prune(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const team = await teamAt(runtime);
  const { mainDir } = repoAt(args.flags.get('repo'), runtime, team);
  // A branch the base took again by subject and patch is saved to the team's state archive first (T5506).
  const branchArchive = team === undefined ? {} : { branchArchive: join(team.kit.paths.archive, 'branches') };
  const base = args.flags.get('base');
  const decision = planPrune(runtime.worktrees.git, { mainDir, base, ...branchArchive });
  if (decision.kind === 'refused') {
    throw new RefusedError(decision.reason);
  }
  const { plan } = decision;
  const remote = await remotePlan(runtime, team, { mainDir, base, ...branchArchive });
  const say = (line: string): void => runtime.out.stdout(line);
  if (!args.switches.has('yes')) {
    describePrune(plan).forEach(say);
    say(pruneSummary(plan, false));
    remoteLines(remote, false).forEach(say);
    say('dry run: nothing changed; give --yes to delete them');
    return EXIT.ok;
  }
  const failed = await applyPrune(plan, runtime.worktrees, say);
  const remoteFailed = remote?.kind === 'ready' ? await applyRemotePrune(remote.plan, runtime.worktrees, say) : 0;
  const planned = plan.deletions.length + (remote?.kind === 'ready' ? remote.plan.deletions.length : 0);
  if (failed + remoteFailed > 0) {
    say(`FAILED ${failed + remoteFailed} of ${planned} branch(es) not deleted; the rest carried out`);
    return EXIT.failed;
  }
  say(`OK ${pruneSummary(plan, true)}`);
  remoteLines(remote, true).forEach(say);
  return EXIT.ok;
}

/** The plan for origin's branches; undefined for a repository with no origin, which has no branch there to prune. */
async function remotePlan(
  runtime: CliRuntime,
  team: TeamAt | undefined,
  request: { readonly mainDir: string; readonly base: string | undefined; readonly branchArchive?: string },
): Promise<RemoteDecision | undefined> {
  const git = runtime.worktrees.git;
  const origin = git.originUrl(request.mainDir);
  if (origin === undefined) {
    return undefined;
  }
  const protectedBranches = team?.config.pushGuard.protectedBranches ?? [];
  return planRemotePrune(git, { ...request, remote: REMOTE, protectedBranches, pulls: await pullLookupOf(runtime, team, origin) });
}

/** What a remote plan prints: a dry run's lines and its counts, or after the deletes the counts; a refused plan, why its branches stay. */
function remoteLines(remote: RemoteDecision | undefined, done: boolean): string[] {
  if (remote === undefined) {
    return [];
  }
  if (remote.kind === 'refused') {
    return [`${REMOTE}: its branches are left as they are: ${remote.reason}`];
  }
  return done ? [`OK ${remoteSummary(remote.plan, true)}`] : [...describeRemotePrune(remote.plan), remoteSummary(remote.plan, false)];
}
