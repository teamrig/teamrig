import { ADVISORY_ACCEPT_COMMAND, ADVISORY_COLLABORATORS_COMMAND } from '../../composition/connector-commands.ts';
import { advisoriesOf } from '../../composition/advisories.ts';
import { planCollaborators, type CollaboratorChange } from '../../issues/advisory-plan.ts';
import { KIT_NAME } from '../../core/home.ts';
import { printable } from '../../core/printable.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { Advisories } from '../../issues/advisories.ts';
import { isLogin } from '../../issues/login.ts';
import { shownLine } from '../../outside-text/gateway.ts';
import { answerNamesLogin, approvedTaskOf } from '../../register/approval.ts';
import type { Task } from '../../register/fold.ts';
import { noPositionals, requiredFlag, type ParsedArgs } from '../args.ts';
import { openTeamKit, requireConfig } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { approversIn } from '../ship-approval.ts';
import { listedTracker } from './listed-tracker.ts';
import { checkedRepo, type CheckedRepo } from './team-repo.ts';

/**
 * {@link ADVISORY_COLLABORATORS_COMMAND} `--add <login> | --remove <login> [--advisory <id>] [--repo <owner/name>]
 * [--task <T id>] [--yes]` (T7373): gives one person a seat on the private security advisories of the team's listed repositories that are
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
  const listed = await listedTracker(runtime, kit.paths.team, config, 'read', args.flags.get('repo'));
  if (listed.kind === 'off') {
    say(listed.line);
    return EXIT.ok;
  }
  const { tracker, repos } = listed;
  if (write && change.kind === 'add') {
    await clearWrite(args, await checkedRepo(args, runtime, repos[0] ?? ''), { named: change.login, act: `add ${change.login}` });
  }
  const advisories = advisoriesOf(runtime.run, runtime.credentials, runtime.env, new SecretScanner(config.register.secretPatterns));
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
  say(write ? `WROTE ${String(changed)} advisory change(s)` : `PREVIEW nothing was written; ${KIT_NAME} ${ADVISORY_COLLABORATORS_COMMAND} ${flag} --yes makes the changes above`);
  return failed ? EXIT.failed : EXIT.ok;
}

/**
 * {@link ADVISORY_ACCEPT_COMMAND} `--advisory <id> [--repo <owner/name>] [--task <T id>] [--yes]` (T7616): accepts a
 * private vulnerability report still in triage as a draft advisory, on the team's listed repository that holds it, so a
 * team takes in a report through its CLI rather than the host's page. Without `--yes` it finds the report and prints
 * what it would do, writing nothing; with it, it moves the report to a draft, its text, severity and credits kept.
 * Accepting is the security reviewer's verdict on a report, so `--yes` needs `--task`: a task of the caller's that
 * the caller's leader approved with a note naming the advisory id (a root team's lead acts alone). A report already a
 * draft is left as it is. Exit 1 when no listed repository holds the report open or a read or the accept failed, 2 when
 * refused.
 */
export async function advisoryAccept(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const id = requiredFlag(args.flags, 'advisory').trim();
  const write = args.switches.has('yes');
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const say = (line: string): void => runtime.out.stdout(line);
  const listed = await listedTracker(runtime, kit.paths.team, config, 'read', args.flags.get('repo'));
  if (listed.kind === 'off') {
    say(listed.line);
    return EXIT.ok;
  }
  const { tracker, repos } = listed;
  if (write) {
    await clearWrite(args, await checkedRepo(args, runtime, repos[0] ?? ''), { named: id, act: `accept ${id}` });
  }
  const advisories = advisoriesOf(runtime.run, runtime.credentials, runtime.env, new SecretScanner(config.register.secretPatterns));
  const told = new Set<string>();
  let failed = false;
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
    const end = await acceptOn({ advisories, repo, id, write, say });
    if (end === 'failed') {
      failed = true;
    } else if (end !== 'absent') {
      if (end === 'accepted') {
        say(write ? `WROTE ${printable(id)} accepted as a draft` : `PREVIEW nothing was written; ${KIT_NAME} ${ADVISORY_ACCEPT_COMMAND} --advisory ${printable(id)} --repo ${repo} --yes accepts it`);
      }
      return failed ? EXIT.failed : EXIT.ok;
    }
  }
  if (!failed) {
    say(`FAILED no open advisory ${printable(id)} (in triage or a draft) in ${repos.join(', ')} that this access can see`);
  }
  return EXIT.failed;
}

/** One repository's accept: its advisories port, the advisory id, whether to write, and the printer. */
export interface AcceptRun {
  readonly advisories: Advisories;
  readonly repo: string;
  readonly id: string;
  readonly write: boolean;
  readonly say: (line: string) => void;
}

/**
 * What one repository came to: the report found in triage and accepted (or, previewing, to accept), found already a
 * draft, not there, or a read or the accept failed.
 */
export type AcceptEnd = 'accepted' | 'draft' | 'absent' | 'failed';

/**
 * Reads `repo`'s open advisories, finds `id` among them (case aside) and, when it is a report in triage, prints the
 * line (its summary escaped: it is a reporter's text) and, writing, accepts it. A draft is already accepted, so it is
 * left as it is: a rerun after a done accept changes nothing.
 */
export async function acceptOn(run: AcceptRun): Promise<AcceptEnd> {
  const { advisories, repo, id, write, say } = run;
  const read = await advisories.openAdvisories(repo);
  if (read.kind === 'failed') {
    say(`FAILED ${repo}: ${read.reason}`);
    return 'failed';
  }
  const advisory = read.advisories.find((open) => open.id.toLowerCase() === id.toLowerCase());
  if (advisory === undefined) {
    return 'absent';
  }
  if (advisory.state === 'draft') {
    say(`UNCHANGED ${repo} ${advisory.id}: already a draft: ${shownLine(advisory.summary)}`);
    return 'draft';
  }
  say(`ACCEPT ${repo} ${advisory.id} (triage to draft): ${shownLine(advisory.summary)}`);
  if (!write) {
    return 'accepted';
  }
  const end = await advisories.acceptReport(repo, advisory.id);
  if (end.kind === 'failed') {
    say(`FAILED ${repo}: ${end.reason}`);
    return 'failed';
  }
  return 'accepted';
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
    throw new RefusedError(`--${kind} ${JSON.stringify(login)} is no login: letters, digits and single inner hyphens, at most 39`);
  }
  return { kind, login };
}

/** What a gated write is approved for: the word its approval note must name (a login, an advisory id), and the act in a refusal's words. */
export interface ApprovedAct {
  readonly named: string;
  readonly act: string;
}

/** The task a gated write was cleared on, with the caller and its leaders: what a second word of its approval is checked on. */
export type GatedTask = Omit<WriteApproval, keyof ApprovedAct>;

/**
 * Refuses a gated `--yes` the caller's leader did not approve for what it names (approvalRefusal); gives the task when
 * it may go, undefined for a caller with no leader. `checked` holds the caller to the team and the repository to the
 * team's, as for every write of `issue` and `pr`.
 */
export async function clearWrite(args: ParsedArgs, checked: CheckedRepo, wanted: ApprovedAct): Promise<GatedTask | undefined> {
  const approvers = approversIn(checked.team.paths.team, checked.config, checked.caller, checked.team.above);
  if (approvers.length === 0) {
    return undefined;
  }
  const id = requiredFlag(args.flags, 'task').trim().toUpperCase();
  const task = (await checked.team.register.snapshot()).state.tasks.get(id);
  const gate: GatedTask = { id, task, caller: checked.caller, approvers };
  const refused = approvalRefusal({ ...gate, ...wanted });
  if (refused !== undefined) {
    throw new RefusedError(`${refused}; nothing was read or written`);
  }
  return gate;
}

/** What a gated write's approval is checked on: the task `--task` names (undefined when the register has none), the caller, its leaders and what the write is for. */
export interface WriteApproval extends ApprovedAct {
  readonly id: string;
  readonly task: Task | undefined;
  readonly caller: string;
  readonly approvers: readonly string[];
}

/**
 * Why a gated write (`--add`, an accept, an answer) may not go, else undefined: the task must exist, be the caller's own (only its
 * owner acts on it), wait on the approval of one of the caller's leaders and have it, and that answer must name what
 * the write is for (a login, an advisory id) as a word, so an approval to add one person lets in no other and one to
 * accept one report accepts no other. A caller with no leader (a root team's lead) needs none.
 */
export function approvalRefusal(check: WriteApproval): string | undefined {
  const { id, task, caller, approvers, named, act } = check;
  if (approvers.length === 0) {
    return undefined;
  }
  if (task === undefined) {
    return `${id} is no task in the register: give --task a task of yours approved to ${act}`;
  }
  if (task.owner !== caller) {
    return `${id} is ${task.owner}'s task, not ${caller}'s: give --task one of your own`;
  }
  if (approvedTaskOf([task], caller, approvers) === undefined) {
    return `${id} has no approval of ${approvers.join(' or ')}: set it waiting approval:${approvers[0] ?? ''} with a note naming ${named}`;
  }
  if (!answerNamesLogin(task, named)) {
    return `the approval of ${id} does not name ${named}: ask for an approval naming ${named}`;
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
  plan.writes.forEach(({ advisory }) => say(`${verb} ${change.login} ${advisory.id} (${advisory.state}): ${shownLine(advisory.summary)}`));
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
