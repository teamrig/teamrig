import { KIT_NAME } from '../../core/home.ts';
import { printable } from '../../core/printable.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { planCollaborators, type CollaboratorChange } from '../../issues/advisory-plan.ts';
import { GITHUB_REPOS_HOST, type Advisories } from '../../issues/host.ts';
import { isLogin } from '../../issues/login.ts';
import { answerNamesLogin, approvedTaskOf } from '../../register/approval.ts';
import type { Task } from '../../register/fold.ts';
import { noPositionals, requiredFlag, type ParsedArgs } from '../args.ts';
import { CONNECTOR_OFF } from '../connector-off.ts';
import { hostsOf, reposOf } from '../issue-hosts.ts';
import { openTeamKit, requireConfig } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { approversIn } from '../ship-approval.ts';
import { githubOffBy } from './issue-sync-auto.ts';
import { checkedRepo } from './team-repo.ts';

/**
 * `advisory collaborators --add <login> | --remove <login> [--advisory <id>] [--repo <owner/name>] [--task <T id>]
 * [--yes]` (T7373): gives one person a seat on the private security advisories of the team's `github.repos` that are
 * still open (in triage or a draft), or takes it away, so a team never hand-edits who may read a report. Without
 * `--yes` it reads the open advisories and prints what it would change, writing nothing; with it, it sets each
 * advisory's lists, every other user and team kept. Adding someone reaches unpublished vulnerability reports, so `--add
 * --yes` needs `--task`: a task of the caller's that the caller's leader approved with a note naming the login (a root
 * team's lead acts alone); a removal and any preview need none. Exit 1 when a repository could not be read or an
 * advisory not changed, 2 when refused.
 */
export async function advisoryCollaborators(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const change = changeOf(args);
  const only = args.flags.get('advisory')?.trim();
  const write = args.switches.has('yes');
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const say = (line: string): void => runtime.out.stdout(line);
  const offBy = githubOffBy(runtime.env);
  if (offBy !== undefined) {
    say(`OFF ${offBy}=${CONNECTOR_OFF} turns GitHub off on this machine; nothing was read or written`);
    return EXIT.ok;
  }
  if (config.github.repos.length === 0) {
    say('OFF no repository to read: list them as "owner/name" under github.repos in the team config; nothing was read or written');
    return EXIT.ok;
  }
  const repos = reposOf(config.github.repos, args.flags.get('repo'));
  if (write && change.kind === 'add') {
    await clearAdd(args, runtime, repos[0] ?? '', change.login);
  }
  // github.repos is GitHub's list, so every repository it names is GitHub's; the advisories are its tracker's.
  const tracker = (await hostsOf(GITHUB_REPOS_HOST, runtime, new SecretScanner(config.register.secretPatterns), config.github.stamp, config.connectors)).tracker;
  const advisories = tracker.advisories;
  if (advisories === undefined) {
    say(`OFF ${tracker.name} keeps no private security advisories; nothing was read or written`);
    return EXIT.ok;
  }
  const told = new Set<string>();
  let failed = false;
  let changed = 0;
  for (const repo of repos) {
    const reach = await tracker.reach(repo, write ? 'write' : 'read');
    if (reach.kind === 'unreachable') {
      say(`FAILED ${repo}: ${reach.reason}`);
      failed = true;
      continue;
    }
    if (!told.has(reach.scope)) {
      told.add(reach.scope);
      say(`ACCESS ${reach.access}`);
    }
    const end = await collaboratorsOn({ advisories, repo, change, only, write, say });
    changed += end.changed;
    failed ||= end.failed;
  }
  const flag = `--${change.kind} ${change.login}`;
  say(write ? `WROTE ${String(changed)} advisory change(s)` : `PREVIEW nothing was written; ${KIT_NAME} advisory collaborators ${flag} --yes makes the changes above`);
  return failed ? EXIT.failed : EXIT.ok;
}

/** The one change `--add` or `--remove` asks, its login of a login's shape; refused for neither, both or a bad login. */
function changeOf(args: ParsedArgs): CollaboratorChange {
  const add = args.flags.get('add');
  const remove = args.flags.get('remove');
  if ((add === undefined) === (remove === undefined)) {
    throw new RefusedError('give exactly one of --add <login> or --remove <login>');
  }
  const kind = add === undefined ? 'remove' : 'add';
  const login = (add ?? remove ?? '').trim();
  if (!isLogin(login)) {
    throw new RefusedError(`--${kind} ${JSON.stringify(login)} is no GitHub login: letters, digits and single inner hyphens, at most 39`);
  }
  return { kind, login };
}

/**
 * Refuses an `--add --yes` the caller's leader did not approve for this login (addRefusal); returns when it may go.
 * The caller must be on the team and the repository the team's, as for every write of `issue` and `pr`.
 */
async function clearAdd(args: ParsedArgs, runtime: CliRuntime, repo: string, login: string): Promise<void> {
  const checked = await checkedRepo(args, runtime, repo);
  const approvers = approversIn(checked.team.paths.team, checked.config, checked.caller, checked.team.above);
  if (approvers.length === 0) {
    return;
  }
  const id = requiredFlag(args.flags, 'task').trim().toUpperCase();
  const task = (await checked.team.register.snapshot()).state.tasks.get(id);
  const refused = addRefusal({ id, task, caller: checked.caller, approvers, login });
  if (refused !== undefined) {
    throw new RefusedError(`${refused}; nothing was read or written`);
  }
}

/** What an add's approval is checked on: the task `--task` names (undefined when the register has none), the caller, its leaders and the login. */
export interface AddApproval {
  readonly id: string;
  readonly task: Task | undefined;
  readonly caller: string;
  readonly approvers: readonly string[];
  readonly login: string;
}

/**
 * Why `--add` may not go, else undefined: the task must exist, be the caller's own (only its owner acts on it), wait
 * on the approval of one of the caller's leaders and have it, and that answer must name the login as a word, so an
 * approval to add one person lets in no other. A caller with no leader (a root team's lead) needs none.
 */
export function addRefusal(check: AddApproval): string | undefined {
  const { id, task, caller, approvers, login } = check;
  if (approvers.length === 0) {
    return undefined;
  }
  if (task === undefined) {
    return `${id} is no task in the register: give --task a task of yours approved to add ${login}`;
  }
  if (task.owner !== caller) {
    return `${id} is ${task.owner}'s task, not ${caller}'s: give --task one of your own`;
  }
  if (approvedTaskOf([task], caller, approvers) === undefined) {
    return `${id} has no approval of ${approvers.join(' or ')}: set it waiting approval:${approvers[0] ?? ''} with a note naming ${login}`;
  }
  if (!answerNamesLogin(task, login)) {
    return `the approval of ${id} does not name ${login}: ask for an approval naming that login`;
  }
  return undefined;
}

/** One repository's run: its advisories port, the change, the one advisory `--advisory` names, whether to write, and the printer. */
export interface CollaboratorRun {
  readonly advisories: Advisories;
  readonly repo: string;
  readonly change: CollaboratorChange;
  readonly only: string | undefined;
  readonly write: boolean;
  readonly say: (line: string) => void;
}

/** What one repository came to: the advisories changed, and whether a read or a write failed. */
export interface CollaboratorEnd {
  readonly changed: number;
  readonly failed: boolean;
}

/**
 * Reads `repo`'s open advisories, prints the plan (one line per advisory to change, its summary escaped: it is a
 * reporter's text) and, writing, sets each in turn. The first failed write stops the repository, since a refused token
 * or a rate limit would refuse the rest too; a rerun reads again and changes only what is left.
 */
export async function collaboratorsOn(run: CollaboratorRun): Promise<CollaboratorEnd> {
  const { advisories, repo, change, only, write, say } = run;
  const read = await advisories.openAdvisories(repo);
  if (read.kind === 'failed') {
    say(`FAILED ${repo}: ${read.reason}`);
    return { changed: 0, failed: true };
  }
  const picked = only === undefined ? read.advisories : read.advisories.filter((advisory) => advisory.id.toLowerCase() === only.toLowerCase());
  if (only !== undefined && picked.length === 0) {
    say(`FAILED ${repo}: no open advisory ${printable(only)} (in triage or a draft) that this access can see`);
    return { changed: 0, failed: true };
  }
  const plan = planCollaborators(picked, change);
  const verb = change.kind === 'add' ? 'ADD' : 'REMOVE';
  say(`REPO ${repo}: ${String(plan.writes.length)} open advisory(ies) to change, ${String(plan.unchanged.length)} already as asked`);
  plan.writes.forEach(({ advisory }) => say(`${verb} ${change.login} ${advisory.id} (${advisory.state}): ${printable(advisory.summary)}`));
  if (!write) {
    return { changed: 0, failed: false };
  }
  let changed = 0;
  for (const step of plan.writes) {
    const end = await advisories.setCollaborators(repo, step.advisory.id, step.collaborators);
    if (end.kind === 'failed') {
      say(`FAILED ${repo}: ${String(changed)} of ${String(plan.writes.length)} advisory(ies) changed, then: ${end.reason}; a rerun changes the rest`);
      return { changed, failed: true };
    }
    changed += 1;
  }
  return { changed, failed: false };
}
