import { join, resolve } from 'node:path';
import { gitKeys } from '../../composition/git-keys.ts';
import { wireCredentialHelper } from '../../worktree/credential-helper.ts';
import { LeadTree } from '../../config/lead-tree.ts';
import { samePath } from '../../core/paths.ts';
import { classOf } from '../../register/focus.ts';
import type { TaskStatus } from '../../register/model.ts';
import { itemTypeOf } from '../../register/item-types.ts';
import { JsonlEventLog } from '../../register/store.ts';
import { createWorktree, type AddRequest } from '../../worktree/add.ts';
import { isBranchType, taskBranchName } from '../../worktree/branch-name.ts';
import { removalRefusal } from '../../worktree/owner.ts';
import { carryOut, clearLeftover, describeLeftover, describePlan, planRemoval, type RemovalPlan, type WorktreeFolder } from '../../worktree/remove.ts';
import { pruneWorktrees, worktreePruneSummary, type PruneTask } from '../../worktree/worktree-prune.ts';
import { credentialFreeHooks } from '../../deploy/hooks.ts';
import { onePositional, UsageError, type ParsedArgs } from '../args.ts';
import { helperRequestOf } from '../git-helper-request.ts';
import { hostNameOf, identityOf } from '../host.ts';
import { taskIdOf } from '../inputs.ts';
import { rosterOf } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { hiddenVariablesOf } from '../secret-env.ts';
import { repoAt, reposOf, teamAt, type TeamAt } from '../team-repos.ts';
import { worktreeFolderOf } from '../worktree-folder.ts';
import { tabSessionOf } from './tab-session.ts';

/**
 * `worktree add <branch> | --task <T id> [--type <branch type>] [--repo <name>]`: makes a session's worktree the same
 * way every time (worktree/add.ts): a new branch from the remote's newest default branch, in the repository's worktree
 * folder, then its setup run there. With `--task` the branch is named from the task by the team's delivery.branches
 * (worktree/branch-name.ts, T2690). The repository is the one `--repo` names in delivery.repos, else the one the folder
 * it runs in belongs to, with the folder and setup of the delivery.repos entry that lists its main checkout. REFUSED,
 * exit 2, before any change; a fetch, a `git worktree add` or a setup that fails is FAILED, exit 1.
 */
export async function add(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const team = await teamAt(runtime);
  const branch = await branchToAdd(args, runtime, team);
  const place = addPlace(args.flags.get('repo'), runtime, team);
  const { git, files } = runtime.worktrees;
  const hooks = credentialFreeHooks(runtime.hooks, team?.config.delivery.passEnv ?? [], team === undefined ? [] : await hiddenVariablesOf(runtime, team.config));
  const end = await createWorktree({ branch, ...place, env: runtime.env, branches: team?.config.delivery.branches }, { git, files, hooks }, (line) => runtime.out.stdout(line));
  switch (end.kind) {
    case 'refused':
      throw new RefusedError(end.reason);
    case 'failed':
      runtime.out.stdout(`FAILED ${end.reason}`);
      return EXIT.failed;
    case 'added':
      runtime.out.stdout(`OK added ${end.path}`);
      return await wireHelper(place.mainDir, runtime);
  }
}

/**
 * Makes `teamrig git-credential` git's helper for the repository's origin (worktree/credential-helper.ts), through the
 * kit launcher when there is one, so an update never leaves it naming a removed version (#3693): a skip or a refusal
 * leaves git as it was and is said as a NOTE, the worktree being made; a config write that fails is FAILED.
 */
async function wireHelper(mainDir: string, runtime: CliRuntime): Promise<ExitCode> {
  const keys = gitKeys(runtime.credentials);
  const end = await wireCredentialHelper(await helperRequestOf(runtime, mainDir), {
    git: runtime.worktrees.git,
    scopeOf: async (url) => await keys.scopeOf(url, runtime.http),
  });
  switch (end.kind) {
    case 'wired':
      runtime.out.stdout(`OK ${end.line}`);
      return EXIT.ok;
    case 'skipped':
      runtime.out.stdout(`NOTE git's credential helper left as it was: ${end.why}`);
      return EXIT.ok;
    case 'refused':
      runtime.out.stdout(`NOTE git's credential helper left as it was, REFUSED: ${end.why}`);
      return EXIT.ok;
    case 'failed':
      runtime.out.stdout(`FAILED ${end.why}`);
      return EXIT.failed;
  }
}

/** The statuses that end a task's work in its worktree: merged and waiting for its proof, landed, or given up. */
const FINISHED: readonly TaskStatus[] = ['verifying', 'done', 'dropped'];

/** Where `worktree add` makes a worktree: the main checkout git runs in, the folder, and the setup run in it. */
type AddPlace = Pick<AddRequest, 'mainDir' | 'folder' | 'setup'>;

/** The branch `worktree add` makes: the one given, or with `--task` the one the team's delivery.branches names for that task. */
async function branchToAdd(args: ParsedArgs, runtime: CliRuntime, team: TeamAt | undefined): Promise<string> {
  const taskText = args.flags.get('task');
  const type = args.flags.get('type');
  if (taskText === undefined) {
    if (type !== undefined) {
      throw new UsageError('--type sets the branch type of the branch --task names: give --task too');
    }
    return onePositional(args, 'branch');
  }
  const [given] = args.positionals;
  if (given !== undefined) {
    throw new UsageError(`give a branch name or --task, not both ("${given}")`);
  }
  if (type !== undefined && !isBranchType(type)) {
    throw new UsageError(`--type ${type}: expected a branch type, a lowercase letter then lowercase letters and digits, such as feat or fix`);
  }
  const id = taskIdOf(taskText);
  if (team === undefined) {
    throw new RefusedError(`--task names a task on a team's register, and ${runtime.cwd} is in no team: give a branch name instead`);
  }
  const { state } = await new JsonlEventLog(runtime.files, team.kit.paths.events).read();
  const task = state.tasks.get(id);
  if (task === undefined) {
    throw new RefusedError(`team ${team.name}'s register has no ${id}`);
  }
  const { config } = team;
  const named = taskBranchName(
    { id, title: task.title, owner: task.owner, ref: task.ref, itemType: itemTypeOf(task), workClass: classOf(task, config.priorities) },
    config.delivery.branches,
    type,
  );
  if (named.kind === 'refused') {
    throw new RefusedError(named.reason);
  }
  return named.branch;
}

/**
 * A repository's place by its main checkout, with its delivery.repos entry's folder and setup; without one, the folder
 * the host makes its own worktrees in and no setup. Refused where neither names a folder, before any change.
 */
function addPlace(repo: string | undefined, runtime: CliRuntime, team: TeamAt | undefined): AddPlace {
  const { mainDir, config } = repoAt(repo, runtime, team);
  const folder = worktreeFolderOf(runtime, mainDir, config?.worktreeFolder);
  if (folder === undefined) {
    throw new RefusedError(`no worktree folder is set for ${mainDir} and the host names none: set worktreeFolder in its delivery.repos entry`);
  }
  return { mainDir, folder, setup: config?.worktreeSetup };
}

/**
 * `worktree remove <path> [--delete-branch [--base <ref>]] [--dry-run] [--session <id|name>]`: removes a linked git
 * worktree. Each link in it, such as a `node_modules` junction to the main checkout's, is unlinked and seen gone before
 * `git worktree remove` runs, which on Windows would follow the link and empty its target. Anything unsafe is REFUSED,
 * exit 2, before a change: the main checkout, a dirty tree, a real `node_modules` folder, for `--delete-branch` a
 * branch with a commit not on its base, and in a team another session's worktree (`callerRefusal`). In a team, a
 * branch whose commits are on its base by subject alone, as a rebase merge that changed a patch leaves it, is saved as a
 * git bundle in the state archive's `branches` folder, then deleted (T5506). A step that fails partway is FAILED,
 * naming what was already done.
 */
export async function remove(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const path = resolve(runtime.cwd, onePositional(args, 'path'));
  const deleteBranch = args.switches.has('delete-branch');
  const base = args.flags.get('base');
  if (base !== undefined && !deleteBranch) {
    throw new UsageError('--base names the branch to check against for --delete-branch: give both, or neither');
  }
  const team = await teamAt(runtime);
  const request = { path, cwd: runtime.cwd, deleteBranch, base, worktreeFolders: worktreeFolders(runtime, team) };
  // A branch on its base by subject alone is saved to the team's state archive, never deleted, before it goes (T5506).
  const branchArchive = team === undefined ? {} : { branchArchive: join(team.kit.paths.archive, 'branches') };
  const decision = await planRemoval({ ...request, ...branchArchive }, runtime.worktrees);
  if (decision.kind === 'refused') {
    throw new RefusedError(decision.reason);
  }
  if (decision.plan.unchecked !== undefined) {
    runtime.out.stdout(`NOTE ${decision.plan.unchecked}`);
  }
  if (decision.kind === 'leftover') {
    // No session check: a leftover has no branch to own and holds only links and empty folders, nothing to lose (T1051).
    if (args.switches.has('dry-run')) {
      for (const line of describeLeftover(decision.plan)) {
        runtime.out.stdout(line);
      }
      runtime.out.stdout('dry run: nothing changed');
      return EXIT.ok;
    }
    await clearLeftover(decision.plan, runtime.worktrees.files, (line) => runtime.out.stdout(line));
    runtime.out.stdout(`OK cleared the leftover ${decision.plan.top}`);
    return EXIT.ok;
  }
  const refusal = await callerRefusal(args, runtime, team, decision.plan);
  if (refusal !== undefined) {
    throw new RefusedError(refusal);
  }
  if (args.switches.has('dry-run')) {
    for (const line of describePlan(decision.plan)) {
      runtime.out.stdout(line);
    }
    runtime.out.stdout('dry run: nothing changed');
    return EXIT.ok;
  }
  await carryOut(decision.plan, runtime.worktrees, (line) => runtime.out.stdout(line));
  runtime.out.stdout(`OK removed ${decision.plan.top}`);
  return EXIT.ok;
}

/**
 * `worktree prune [--repo <name>] [--base <ref>] [--yes] [--session <id|name>]`: removes the caller's own worktrees whose
 * task is finished and whose work is on the base, each with its branch (worktree/worktree-prune.ts, T5570). A dry run
 * by default. REFUSED, exit 2, outside a team, where no register tells whose a worktree is, for a caller that names no
 * session, and when git cannot list the worktrees; FAILED, exit 1, when any removal failed, the rest carried out.
 */
export async function prune(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const team = await teamAt(runtime);
  if (team === undefined) {
    throw new RefusedError(`${runtime.cwd} is in no team, so no register tells which worktrees are yours: remove one with teamrig worktree remove <path>`);
  }
  const { mainDir } = repoAt(args.flags.get('repo'), runtime, team);
  const { kit, config } = team;
  const caller = await tabSessionOf(args, runtime, kit, await rosterOf(runtime, kit, config), 'removes worktrees only as itself');
  if (caller === undefined) {
    throw new RefusedError(`worktree prune removes one session's worktrees, and nothing names it: give --session <id|name>`);
  }
  const { state } = await new JsonlEventLog(runtime.files, kit.paths.events).read();
  const taskOf = (id: string): PruneTask | undefined => {
    const task = state.tasks.get(id);
    return task === undefined ? undefined : { owner: task.owner, finished: FINISHED.includes(task.status) };
  };
  const apply = args.switches.has('yes');
  const say = (line: string): void => runtime.out.stdout(line);
  const end = await pruneWorktrees({ mainDir, cwd: runtime.cwd, base: args.flags.get('base'), caller, taskOf }, runtime.worktrees, apply, say);
  if (end.kind === 'refused') {
    throw new RefusedError(end.reason);
  }
  const { result } = end;
  const summary = worktreePruneSummary(result, apply);
  if (result.failed > 0) {
    say(summary);
    say(`FAILED ${result.failed} worktree(s) not ${apply ? 'removed; the rest carried out' : 'read; nothing removed'}`);
    return EXIT.failed;
  }
  say(apply ? `OK ${summary}` : summary);
  if (!apply) {
    say('dry run: nothing removed; give --yes to remove them, and the files git ignores in them');
  }
  return EXIT.ok;
}

/**
 * Why the caller may not carry out `plan`, or undefined when it may: in a team, a session removes its own worktrees,
 * those of the sessions it leads, and a merged one on a detached HEAD (owner.ts). Nothing is checked outside a team,
 * nor for the person at a terminal outside the AI CLI who names no session; a tab of the AI CLI bound to no session must
 * name one.
 */
async function callerRefusal(args: ParsedArgs, runtime: CliRuntime, team: TeamAt | undefined, { onBranch, mergedInto }: RemovalPlan): Promise<string | undefined> {
  if (team === undefined) {
    return undefined;
  }
  const { kit, config } = team;
  const caller = await tabSessionOf(args, runtime, kit, await rosterOf(runtime, kit, config), 'removes worktrees only as itself');
  if (caller === undefined) {
    const inHostTab = identityOf(runtime).sessionId !== undefined;
    return inHostTab ? `this ${hostNameOf(runtime)} tab is bound to no session of team ${team.name}: give --session <id|name>` : undefined;
  }
  const { state } = await new JsonlEventLog(runtime.files, kit.paths.events).read();
  return removalRefusal({ caller, branch: onBranch, mergedInto, ownerOf: (task) => state.tasks.get(task)?.owner, tree: new LeadTree(config) });
}

/**
 * The folders worktrees are made in: each of the team's delivery.repos, and the one of the repository the command runs
 * in. A repository with no folder set, on a host that names none, has no such folder: nothing there is cleared as a
 * leftover, and the removal of a worktree git lists goes on as ever.
 */
function worktreeFolders(runtime: CliRuntime, team: TeamAt | undefined): WorktreeFolder[] {
  const repos = reposOf(team);
  const checkouts = repos.map((entry) => ({ mainDir: resolve(entry.mainDir), configured: entry.config.worktreeFolder }));
  const [main] = runtime.worktrees.git.worktrees(runtime.cwd) ?? [];
  if (main !== undefined) {
    checkouts.push({ mainDir: resolve(main.path), configured: repos.find((entry) => samePath(entry.mainDir, main.path, runtime.platform))?.config.worktreeFolder });
  }
  return checkouts.flatMap(({ mainDir, configured }) => {
    const folder = worktreeFolderOf(runtime, mainDir, configured);
    return folder === undefined ? [] : [{ folder, mainDir }];
  });
}

