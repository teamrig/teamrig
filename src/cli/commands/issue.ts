import { resolve } from 'node:path';
import type { KitConfig } from '../../config/types.ts';
import { issueRef } from '../../sync/map.ts';
import { assignIssue, loginRefusal, MAX_ASSIGN_LOGINS } from '../../issues/assign.ts';
import { plainLine } from '../../core/printable.ts';
import { CLOSE_REASONS, parseIssueTarget, targetText, type CloseReason, type IssueQuery, type IssueTarget } from '../../issues/host.ts';
import { openIssue } from '../../issues/open.ts';
import { assignDesign } from '../../issues/assignable.ts';
import { DESIGN_LABEL } from '../../issues/design-label.ts';
import { designAgreedCheck } from '../../issues/design-agreed.ts';
import { KIT_NAME } from '../../core/home.ts';
import { searchIssues, showIssue } from '../../issues/read.ts';
import { bareRef, refOf } from '../../issues/ref.ts';
import { checkReply, commentNaming, followupBody, sendReply, type FollowUp, type ReplyWrite } from '../../issues/reply.ts';
import { issueDoc, mirroredIssues, mirrorsIssue, similarIssues } from '../../issues/similar.ts';
import { markChanges, markOf } from '../../issues/seen.ts';
import type { ThreadRead } from '../../issues/thread-read.ts';
import { SeenStore, seenRef } from '../../issues/seen-store.ts';
import { StaleGuardTracker } from '../../issues/stale-guard.ts';
import { holderOf } from '../../issues/status-push.ts';
import { issueAssigneesOf } from '../../composition/issue-assignees.ts';
import { textReadingOf } from '../../composition/outside-reader.ts';
import { labelRefusal, lengthRefusal } from '../../issues/post-refusal.ts';
import { editIssueBody, editPostedComment, labelIssue, reopenIssue, transferIssue, writeIssue, type IssueWrite, type ReopenWrite } from '../../issues/write.ts';
import { shownLine } from '../../outside-text/gateway.ts';
import { lengthOf } from '../../outside-text/outside-text.ts';
import type { Post } from '../../outside-text/post-gate.ts';
import type { Task } from '../../register/fold.ts';
import { issueShape, replacedRefNote } from '../../sync/migrate.ts';
import { secretRulesOf } from '../../secret-guard/rules.ts';
import { noPositionals, onePositional, requiredFlag, somePositionals, type Flags, type ParsedArgs } from '../args.ts';
import { withDescriptions } from '../card-texts.ts';
import { secretFilesOf } from '../secret-files.ts';
import type { Hosts } from '../issue-hosts.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { reportRotation, set } from './register.ts';
import { openTeam } from './register-team.ts';
import { checkedPost, checkedRepo, hostsAfter, postGateOf, type CheckedPost, type CheckedRepo } from './team-repo.ts';

/**
 * `issue reply <owner/name#n> --body-file <path> [--status <status>] [--pr <n>] [--followup <title>
 * [--followup-body-file <path>]] [--assign <login,...>]` (T3169, replacing `issue comment`): a maintainer's reply that
 * takes the thread's state with its words, so a thread never says more than it shows (#922 read "Picking this up"
 * while still status:open, unassigned, its pull request unlinked). Through the host whose config list names the
 * repository (issues/host.ts; GitHub, github.repos, is the only one so far), with the checks every write has: the
 * caller on the team, no empty text, secret shape, private data or task id in what is posted.
 *
 * All reads come first and a refusal writes nothing: the thread, the `--pr` (an open pull request of the repository),
 * each `--assign` login. Then `--status` sets the task holding the issue through `teamrig set` (its own gates, and
 * `--note`, `--evidence`, `--skill`, `--followups`, `--waits`, `--proof` passed to it), and the reply sends the issue's
 * status from the register, the assignees, the pull request's link, the follow-up issue, and the comment last
 * (issues/reply.ts). On a pull request (no status of its own) it refuses `--status` and `--pr` and needs labels on
 * it. Before any of it, the issue and the `--pr` must be as the session last read them (the stale-write gate). Exit 1
 * when the host failed, else 0.
 */
export async function issueReply(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const pull = pullOf(args.flags.get('pr'));
  const assign = labelsOf(args.flags.get('assign'), '--assign');
  const status = args.flags.get('status');
  const passed = SET_FLAGS.filter((name) => args.flags.has(name));
  if (status === undefined && passed.length > 0) {
    throw new RefusedError(`--${passed.join(', --')} go to the task with --status: give the status the reply sets`);
  }
  const checked = await checkedRepo(args, runtime, target.repo);
  const body = await bodyFileOf(requiredFlag(args.flags, 'body-file'), runtime, checked.config);
  const followup = await followupOf(args.flags, runtime, checked.config, target);
  const posts = replyPosts(target, body, followup).map((post) => checkedPost(checked, post));
  const threads = pull === undefined ? [target] : [target, { repo: target.repo, number: pull }];
  return gated(checked, runtime, posts, threads, (hosts) => sendChecked(hosts, { args, runtime, checked, target, body, pull, assign, followup, status, passed }));
}

/** What `issue reply` read and checked before its host. */
interface ReplyAsk {
  readonly args: ParsedArgs;
  readonly runtime: CliRuntime;
  readonly checked: CheckedRepo;
  readonly target: IssueTarget;
  readonly body: string;
  readonly pull: number | undefined;
  readonly assign: readonly string[];
  readonly followup: FollowUp | undefined;
  readonly status: string | undefined;
  readonly passed: readonly string[];
}

/** The reply's reads, the `--status` set, then its writes, once the gate found the threads as the session read them. */
async function sendChecked(hosts: Hosts, ask: ReplyAsk): Promise<ExitCode> {
  const { args, runtime, checked, target, body, pull, assign, followup, status, passed } = ask;
  const say = (line: string): void => runtime.out.stdout(line);
  const write: ReplyWrite = { target, body, assign, ...(pull === undefined ? {} : { pull }), ...(followup === undefined ? {} : { followup }) };
  const check = await checkReply(hosts.tracker, write, say);
  if (check.kind === 'refused') {
    throw new RefusedError(`${check.reason}; nothing was written`);
  }
  const { logins } = issueAssigneesOf(checked.config);
  const gate = postGateOf(checked);
  if (check.reads.issue.pull) {
    if (status !== undefined) {
      throw new RefusedError(`${targetText(target)} is a pull request, which shows no status of its own: --status sets the issue it answers; nothing was written`);
    }
    return (await sendReply(hosts.tracker, gate, write, check.reads, undefined, logins, say)) ? EXIT.ok : EXIT.failed;
  }
  const before = await holdingTask(runtime, target);
  if (status !== undefined) {
    const wanted = TASK_STATUS_OF_LABEL[status] ?? status;
    if (wanted !== before.status || passed.length > 0) {
      const setExit = await set({ command: 'set', positionals: [before.id], flags: setFlagsOf(args.flags, wanted, passed), switches: new Set(), rest: [], help: false, common: new Map() }, runtime);
      if (setExit !== EXIT.ok) {
        say(`STOPPED ${targetText(target)}: ${before.id} was not set, so nothing was written to the thread`);
        return setExit;
      }
    }
  }
  // Read again after the set: the status the thread shows is the one the register now holds.
  return (await sendReply(hosts.tracker, gate, write, check.reads, await holdingTask(runtime, target), logins, say)) ? EXIT.ok : EXIT.failed;
}

/** The `teamrig set` flags `issue reply` passes on with `--status`. */
const SET_FLAGS = ['note', 'evidence', 'skill', 'followups', 'waits', 'proof'] as const;

/** The task status each status label word names, for `--status` given as the thread shows it. */
const TASK_STATUS_OF_LABEL: Readonly<Partial<Record<string, string>>> = { 'in review': 'verifying', 'in progress': 'in-progress', claimed: 'open' };

/** The flags of the `teamrig set` a reply runs: the status, the caller and each passed flag given. */
function setFlagsOf(flags: Flags, status: string, passed: readonly string[]): Flags {
  const out = new Map<string, string>([['status', status]]);
  for (const name of [...passed, 'session']) {
    const value = flags.get(name);
    if (value !== undefined) {
      out.set(name, value);
    }
  }
  return out;
}

/** The pull request number `--pr` gives, or undefined without it; refused when it is no number. */
function pullOf(text: string | undefined): number | undefined {
  if (text === undefined) {
    return undefined;
  }
  const number = /^#?([1-9][0-9]*)$/u.exec(text.trim())?.[1];
  if (number === undefined) {
    throw new RefusedError(`--pr ${text} is no pull request number: give the number of the pull request that answers the issue, such as --pr 1272`);
  }
  return Number(number);
}

/**
 * The follow-up of `target` that `--followup` names, its body what `--followup-body-file` holds (nothing without it) and
 * the line naming `target`; refused when the body file comes alone, or holds white space only.
 */
async function followupOf(flags: Flags, runtime: CliRuntime, config: KitConfig, target: IssueTarget): Promise<FollowUp | undefined> {
  const title = flags.get('followup');
  const bodyFile = flags.get('followup-body-file');
  if (title === undefined) {
    if (bodyFile !== undefined) {
      throw new RefusedError('--followup-body-file is the body of the --followup issue: give its title with --followup');
    }
    return undefined;
  }
  const given = bodyFile === undefined ? '' : await bodyFileOf(bodyFile, runtime, config);
  if (given !== '') {
    refuseEmpty('--followup-body-file', given);
  }
  return { title: title.trim(), body: followupBody(given, target) };
}

/** Refuses a file's text that is nothing but white space, which the line joined to it would hide from the gate. */
function refuseEmpty(subject: string, given: string): void {
  const reason = lengthRefusal(subject, given);
  if (reason !== undefined) {
    throw new RefusedError(reason);
  }
}

/**
 * The texts of a reply to check, each as it is posted, since a join can make what neither part holds. The comment names
 * its follow-up by a number no one knows before it is open, so the number of `target` stands in for it here, and
 * sendReply checks the comment again with the real one.
 */
function replyPosts(target: IssueTarget, body: string, followup: FollowUp | undefined): readonly Post[] {
  if (followup === undefined) {
    return [{ subject: '--body-file', kind: 'comment', text: body }];
  }
  refuseEmpty('--body-file', body);
  return [
    { subject: '--followup', kind: 'issue', text: followup.title },
    { subject: '--followup-body-file', kind: 'issue', text: followup.body },
    { subject: '--body-file', kind: 'comment', text: commentNaming(body, target.number) },
  ];
}

/** The `--comment` a close or a reopen posts first, checked; undefined without one. */
function commentPost(checked: CheckedRepo, comment: string | undefined): CheckedPost | undefined {
  return comment === undefined ? undefined : checkedPost(checked, { subject: '--comment', kind: 'comment', text: comment });
}

/**
 * The task holding the issue `target` as the status push picks it, refused when none does (the sync adds one) or when
 * two or more active tasks share it, as the push then writes nothing to it and the reply's status would be a guess.
 */
async function holdingTask(runtime: CliRuntime, target: IssueTarget): Promise<Task> {
  const team = await openTeam(runtime, 'read');
  const holder = holderOf(target, (await team.register.snapshot()).state.tasks.values());
  if (holder === undefined) {
    throw new RefusedError(`no task holds ${targetText(target)}, so the reply has no status to show: run teamrig issue sync, or add the task with --ref ${refOf(target)}; nothing was written`);
  }
  if (holder.kind === 'shared') {
    throw new RefusedError(`${holder.tasks.join(', ')} all hold ${targetText(target)}, so no one task's status speaks for it: finish or drop all but one, or move the others' --ref; nothing was written`);
  }
  return holder.task;
}

/**
 * `issue edit <owner/name#n> --body-file <path>` (T3021): replaces the body (the description) of one issue or pull
 * request of the team's repositories with the text of a file, through the same host and checks as `issue reply`;
 * the title, state, labels and assignees stay. A file is the input, as a full description runs to many lines a shell
 * argument would mangle; a byte-order mark an editor put at its start is dropped. With `--comment <id|link>` (T5081)
 * the file's text replaces that posted comment instead, only one the team's access wrote, and only with `--yes`:
 * without it, a dry run says what would change. Exit 1 when the host failed, 2 when refused, else 0.
 */
export async function issueEdit(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const comment = args.flags.get('comment');
  const confirmed = args.switches.has('yes');
  if (comment === undefined && confirmed) {
    throw new RefusedError('--yes confirms a --comment edit: give the comment to edit with --comment, or leave --yes out');
  }
  const checked = await checkedRepo(args, runtime, target.repo);
  const body = await bodyFileOf(requiredFlag(args.flags, 'body-file'), runtime, checked.config);
  const post = checkedPost(checked, { subject: '--body-file', kind: comment === undefined ? 'issue' : 'comment', text: body });
  const say = (line: string): void => runtime.out.stdout(line);
  if (comment === undefined) {
    return gated(checked, runtime, [post], [target], async (hosts) => ((await editIssueBody(hosts.tracker, { target, body: post.text }, say)) ? EXIT.ok : EXIT.failed));
  }
  return gated(checked, runtime, [post], [target], async (hosts) => {
    const end = await editPostedComment(hosts.tracker, { target, comment, body: post.text, confirmed }, say);
    if (end.kind === 'refused') {
      throw new RefusedError(`${end.reason}; nothing was changed`);
    }
    return end.kind === 'failed' ? EXIT.failed : EXIT.ok;
  });
}

/**
 * The text of the `--body-file` at `given`, resolved from the working folder, its byte-order mark dropped. A file the
 * secret guard keeps sessions from reading (secretGuard.paths with the defaults) is refused before it is read: the
 * guard sees a teamrig argument, not a file read, so without this the CLI would post a key file the text checks find
 * no shape in. The refusal names the flag, never the file's text.
 */
async function bodyFileOf(given: string, runtime: CliRuntime, config: KitConfig): Promise<string> {
  const path = resolve(runtime.cwd, given);
  if (secretRulesOf(config.secretGuard, runtime.userHome, runtime.platform, secretFilesOf(runtime)).paths.listed(path)) {
    throw new RefusedError(`--body-file names a file the secret guard keeps (secretGuard.paths): ${given} is never read or posted`);
  }
  const text = await runtime.files.read(path);
  if (text === undefined) {
    throw new RefusedError(`no file ${path}: --body-file takes the file holding the new body`);
  }
  return text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;
}

/** The mark some Windows editors write first in a UTF-8 file; it is no part of the text. */
const BYTE_ORDER_MARK = '\ufeff';

/**
 * `issue close <owner/name#n> [--comment <text>] [--reason completed|not-planned|duplicate] [--duplicate-of
 * <owner/name#n>]` (T2660, T2679, T2999): closes one issue or pull request of the team's repositories, first posting
 * `--comment` when given, through the same host and checks as `issue reply`; `--reason` is the one the host
 * shows. `--duplicate-of` closes it as a duplicate of another issue of the same repository, which the host links.
 * A failed comment closes nothing. Exit 1 when the host failed, else 0.
 */
export async function issueClose(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const comment = args.flags.get('comment');
  const given = closeReasonOf(args.flags.get('reason'));
  const duplicateOf = duplicateOfFlag(args.flags.get('duplicate-of'), target, given);
  const reason: CloseReason | undefined = duplicateOf === undefined ? given : 'duplicate';
  const checked = await checkedRepo(args, runtime, target.repo);
  const post = commentPost(checked, comment);
  const write: IssueWrite = {
    target,
    close: true,
    ...(post === undefined ? {} : { comment: post.text }),
    ...(reason === undefined ? {} : { reason }),
    ...(duplicateOf === undefined ? {} : { duplicateOf }),
  };
  return gated(checked, runtime, post === undefined ? [] : [post], [target], async (hosts) => ((await writeIssue(hosts.tracker, write, (line) => runtime.out.stdout(line))) ? EXIT.ok : EXIT.failed));
}

/**
 * `issue reopen <owner/name#n> [--comment <text>]` (T5612): reopens one closed issue or pull request of the team's
 * repositories, first posting `--comment` when given, through the same host and checks as `issue close`; reopening a
 * pull request makes GitHub read its branch again, which refreshes a head it showed stale. A tracker without the
 * reopen capability is refused, and a failed comment reopens nothing. Exit 1 when the host failed, else 0.
 */
export async function issueReopen(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const comment = args.flags.get('comment');
  const checked = await checkedRepo(args, runtime, target.repo);
  const post = commentPost(checked, comment);
  const write: ReopenWrite = { target, ...(post === undefined ? {} : { comment: post.text }) };
  return gated(checked, runtime, post === undefined ? [] : [post], [target], async (hosts) => ((await reopenIssue(hosts.tracker, write, (line) => runtime.out.stdout(line))) ? EXIT.ok : EXIT.failed));
}

/**
 * `issue transfer <owner/name#n> --to <owner/name> [--yes]` (T7571): moves one issue to another of the team's
 * repositories, through the same host and checks as `issue close`, the thread checked as the session read it. Without
 * `--yes` it only says the move. Once moved, every task of the working set holding the old ref holds the new one, as
 * the issue's number there is new; a task the register refuses is named with the command that sets it. Exit 1 when the
 * host failed, 2 when refused (a task's ref included), else 0.
 */
export async function issueTransfer(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const toRepo = requiredFlag(args.flags, 'to');
  const checked = await checkedRepo(args, runtime, target.repo);
  const to = await checkedRepo(args, runtime, toRepo);
  if (to.kind !== checked.kind) {
    throw new RefusedError(`${toRepo} is on another host than ${target.repo}, and an issue moves only within one; nothing was written`);
  }
  const write = { target, toRepo, confirmed: args.switches.has('yes') };
  return gated(checked, runtime, [], [target], async (hosts) => {
    const end = await transferIssue(hosts.tracker, write, (line) => runtime.out.stdout(line));
    if (end.kind === 'moved') {
      return movedRefs(runtime, checked.caller, target, end.target);
    }
    return end.kind === 'said' ? EXIT.ok : EXIT.failed;
  });
}

/**
 * Points every task of the working set holding `from`'s ref at `to`'s, each by `by` as `update <id> --ref` would, so
 * the register's policy judges each write. A REF line per task moved; a REFUSED line naming the command that sets it
 * per task refused, then exit 2.
 */
async function movedRefs(runtime: CliRuntime, by: string, from: IssueTarget, to: IssueTarget): Promise<ExitCode> {
  const team = await openTeam(runtime, 'write');
  const old = refOf(from).toLowerCase();
  const ref = refOf(to);
  const holders = [...(await team.register.snapshot()).state.tasks.values()].filter((task) => task.ref?.toLowerCase() === old);
  let refused = false;
  for (const task of holders) {
    const verdict = await team.register.update(by, task.id, { ref }, replacedRefNote(refOf(from)));
    if (!verdict.ok) {
      runtime.out.stdout(`REFUSED ${task.id}: ${verdict.error}; set it with ${KIT_NAME} update ${task.id} --ref ${ref}`);
      refused = true;
      continue;
    }
    reportRotation(runtime, verdict.value.rotation, team.paths);
    runtime.out.stdout(`REF ${task.id} ${ref}`);
  }
  return refused ? EXIT.refused : EXIT.ok;
}

/**
 * `issue label <owner/name#n> [--add <label,...>] [--remove <label,...>]` (T2679): adds labels to and takes labels
 * off one issue or pull request of the team's repositories, through the same host and caller checks as `issue
 * comment`. Each label to add must already be the repository's, or one it may make: teamrig's own, one its label file
 * names or one the team's github.areaOwners names (issues/write.ts); a label in both lists, or one no host takes, is
 * refused before anything runs. Taking the design label off marks a design agreed, so it is refused, changing
 * nothing, while the issue's body lacks a required design section (issues/design-agreed.ts, T7254). Exit 2 when
 * refused, 1 when the host failed, else 0.
 */
export async function issueLabel(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const add = labelsOf(args.flags.get('add'), '--add');
  const remove = labelsOf(args.flags.get('remove'), '--remove');
  if (add.length === 0 && remove.length === 0) {
    throw new RefusedError('issue label needs --add or --remove, each a comma-separated list of labels');
  }
  const both = add.find((label) => remove.includes(label));
  if (both !== undefined) {
    throw new RefusedError(`the label ${JSON.stringify(both)} is in both --add and --remove: give it in one`);
  }
  const checked = await checkedRepo(args, runtime, target.repo);
  const areaLabels = Object.keys(checked.config.github.areaOwners);
  // The tracker holds the labels, the code host the repository's label file.
  return gated(checked, runtime, [], [target], async (hosts) => {
    const say = (line: string): void => runtime.out.stdout(line);
    const agreed = await designAgreedCheck(hosts.tracker, target, remove);
    if (agreed.kind === 'refused') {
      say(agreed.line);
      return EXIT.refused;
    }
    if (agreed.kind === 'failed') {
      say(`FAILED ${targetText(target)}: ${agreed.reason}; nothing was changed`);
      return EXIT.failed;
    }
    return (await labelIssue(hosts.tracker, hosts.codeHost, postGateOf(checked), { target, add, remove, areaLabels }, say)) ? EXIT.ok : EXIT.failed;
  });
}

/**
 * `issue assign <owner/name#n> [--add <login,...>] [--remove <login,...>]` (T3228): adds assignees to and takes
 * them off one issue or pull request of the team's repositories, through the same host and caller checks as `issue
 * label`. Each login to add is read as one the host may assign to that item, and an add to a design issue is
 * refused but for the logins in github.designAssignees (issues/assign.ts). Refused before anything runs: neither list, a login in both or no login at all, or more
 * than MAX_ASSIGN_LOGINS together. Exit 2 when refused, 1 when the host failed, else 0.
 */
export async function issueAssign(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const add = loginsOf(args.flags.get('add'), '--add');
  const remove = loginsOf(args.flags.get('remove'), '--remove');
  if (add.length === 0 && remove.length === 0) {
    throw new RefusedError('issue assign needs --add or --remove, each a comma-separated list of logins');
  }
  const both = add.find((login) => remove.some((other) => other.toLowerCase() === login.toLowerCase()));
  if (both !== undefined) {
    throw new RefusedError(`${both} is in both --add and --remove: give the login in one`);
  }
  if (add.length + remove.length > MAX_ASSIGN_LOGINS) {
    throw new RefusedError(`issue assign takes at most ${MAX_ASSIGN_LOGINS} logins in all, not ${add.length + remove.length}: an item goes to its takers`);
  }
  const checked = await checkedRepo(args, runtime, target.repo);
  const { design: designAssignees } = issueAssigneesOf(checked.config);
  return gated(checked, runtime, [], [target], async (hosts) => {
    const end = await assignIssue(hosts.tracker, { target, add, remove, designAssignees }, (line) => runtime.out.stdout(line));
    return end === 'done' ? EXIT.ok : end === 'refused' ? EXIT.refused : EXIT.failed;
  });
}

/** The logins of a comma-separated `flag`, each trimmed, a leading @ dropped, and named once in any case; refused when one is no login. */
function loginsOf(text: string | undefined, flag: string): string[] {
  if (text === undefined) {
    return [];
  }
  const logins: string[] = [];
  for (const given of text.split(',')) {
    const login = given.trim().replace(/^@/u, '');
    const refused = loginRefusal(login);
    if (refused !== undefined) {
      throw new RefusedError(`${flag}: ${refused}`);
    }
    if (!logins.some((one) => one.toLowerCase() === login.toLowerCase())) {
      logins.push(login);
    }
  }
  return logins;
}

/** The close reason `--reason` names, or undefined when it is not given; refused when it names none. */
function closeReasonOf(text: string | undefined): CloseReason | undefined {
  if (text === undefined) {
    return undefined;
  }
  const reason = CLOSE_REASONS.find((one) => one === text);
  if (reason === undefined) {
    throw new RefusedError(`--reason takes ${CLOSE_REASONS.join(', ')}, not ${JSON.stringify(text)}`);
  }
  return reason;
}

/** The labels of a comma-separated `flag`, each trimmed and named once; refused when one is no label name. */
function labelsOf(text: string | undefined, flag: string): string[] {
  if (text === undefined) {
    return [];
  }
  const labels = [...new Set(text.split(',').map((label) => label.trim()))];
  for (const label of labels) {
    const refused = labelRefusal(label);
    if (refused !== undefined) {
      throw new RefusedError(`${flag}: ${refused}`);
    }
  }
  return labels;
}

/**
 * The issue `--duplicate-of` names, or undefined when it is not given. Refused with a reason other than duplicate,
 * when it names no issue, the closed one itself, or one of another repository: the close's access is for its own.
 */
function duplicateOfFlag(text: string | undefined, target: IssueTarget, reason: CloseReason | undefined): IssueTarget | undefined {
  if (text === undefined) {
    return undefined;
  }
  if (reason !== undefined && reason !== 'duplicate') {
    throw new RefusedError(`--duplicate-of closes as a duplicate, so it takes no --reason ${reason}`);
  }
  const original = parseIssueTarget(text);
  if (original === undefined) {
    throw new RefusedError(`--duplicate-of ${text} names no issue: give it as owner/name#number, such as acme/web#7`);
  }
  if (original.repo !== target.repo) {
    throw new RefusedError(`--duplicate-of names an issue of ${original.repo}: name one of ${target.repo}, the repository of the issue it closes`);
  }
  if (original.number === target.number) {
    throw new RefusedError(`--duplicate-of names ${targetText(target)} itself: name the issue it duplicates`);
  }
  return original;
}

/**
 * `issue similar <owner/name#n>` (T2695): the issues the register mirrors that may be duplicates of the one named, best
 * first (issues/similar.ts): TF-IDF over the mirrored titles and bodies, at most SIMILAR_TOP at or above
 * `github.similarThreshold`. It reads the register only, never the host, so the issue must be in it (`issue sync` adds
 * it). A snapshot's task line leaves the body out (T4781), so the bodies compared, the named issue's and the mirrored
 * ones', come from the history when any of them is cut (withDescriptions). Exit 0, with or without candidates.
 */
export async function issueSimilar(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const { config, register } = await openTeam(runtime, 'read');
  const working = await register.snapshot();
  const ref = issueRef(target.repo, target.number);
  const named = [...working.state.tasks.values()].find((task) => task.ref?.toLowerCase() === ref);
  if (named === undefined || named.ref === null) {
    throw new RefusedError(`${targetText(target)} is not in the task list: teamrig issue sync adds a task for each open issue of github.repos`);
  }
  const ownRef = named.ref;
  const now = new Date(runtime.clock.now());
  const mirrored = mirrorsIssue(now, config.github.closedDays);
  const read = await withDescriptions(working, () => register.history(), (task) => task.id === named.id || mirrored(task));
  const tasks = [...read.state.tasks.values()];
  const own = read.state.tasks.get(named.id) ?? named;
  const corpus = mirroredIssues(tasks, now, config.github.closedDays).filter((doc) => doc.ref !== ownRef);
  const threshold = config.github.similarThreshold;
  const matches = similarIssues(issueDoc(ownRef, own), corpus, threshold);
  const ids = new Map(tasks.flatMap((task) => (task.ref === null ? [] : [[task.ref, task.id] as const])));
  const found = matches.length === 0 ? 'none' : String(matches.length);
  runtime.out.stdout(`SIMILAR ${targetText(target)} (${own.id}): ${found} of ${corpus.length} mirrored issues at or above ${threshold} (github.similarThreshold)`);
  for (const match of matches) {
    runtime.out.stdout(`${match.score.toFixed(2)} ${bareRef(match.ref)} ${ids.get(match.ref) ?? '-'} ${match.title}`);
  }
  return EXIT.ok;
}

/**
 * `issue search <words...> --repo <owner/name> [--state open|closed|all] [--kind issue|pull|all]` (T4860): the
 * issues and pull requests of one of the team's repositories whose text holds the words, each kind best match first
 * and at most SEARCH_PAGE of it, through its tracker's own search (issues/read.ts), so a skill looks for a duplicate
 * without the host's tool. Open issues by default. The words are plain text: a qualifier reaching past the repository
 * is refused by the tracker. Exit 1 when the tracker has no search (a connector before plugin API 0.3.0) or the host
 * failed, else 0, with or without matches.
 */
export async function issueSearch(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const words = somePositionals(args, 'words').join(' ').trim();
  if (words === '') {
    throw new RefusedError('issue search needs the words to look for, such as teamrig issue search login fails --repo acme/web');
  }
  const query: IssueQuery = { words, state: choiceOf(args.flags, 'state', SEARCH_STATES, 'open'), kind: choiceOf(args.flags, 'kind', SEARCH_KINDS, 'issue') };
  const repo = requiredFlag(args.flags, 'repo');
  const hosts = await hostsAfter(await checkedRepo(args, runtime, repo), runtime, [], 'read');
  if (hosts === undefined) {
    return EXIT.ok;
  }
  return (await searchIssues(hosts.tracker, repo, query, (line) => runtime.out.stdout(line))) === 'failed' ? EXIT.failed : EXIT.ok;
}

/** The states and kinds `issue search` takes. */
const SEARCH_STATES = ['open', 'closed', 'all'] as const;
const SEARCH_KINDS = ['issue', 'pull', 'all'] as const;

/** The value of `--<flag>`, one of `choices`, or `fallback` without it; refused when it is none of them. */
function choiceOf<T extends string>(flags: Flags, flag: string, choices: readonly T[], fallback: T): T {
  const given = flags.get(flag);
  if (given === undefined) {
    return fallback;
  }
  const choice = choices.find((one) => one === given);
  if (choice === undefined) {
    throw new RefusedError(`--${flag} takes ${choices.join(', ')}, not ${JSON.stringify(given)}`);
  }
  return choice;
}

/**
 * `issue show <owner/name#n> [--comments]` (T4860): one issue or pull request of the team's repositories as its
 * tracker holds it now: state, kind, title, labels, assignees, author and body (issues/read.ts), all outside text
 * printed so it cannot add lines of its own, with a flag for each thing an outsider's text hides, offers or presses
 * for; `--comments` adds the thread's comments, read the same way. Exit 1 when the tracker shows no such item or a
 * read failed, else 0.
 */
export async function issueShow(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const checked = await checkedRepo(args, runtime, target.repo);
  const hosts = await hostsAfter(checked, runtime, [], 'read');
  if (hosts === undefined) {
    return EXIT.ok;
  }
  const reading = textReadingOf(checked.config, runtime.shippedHosts);
  const comments = args.switches.has('comments');
  return (await showIssue(hosts.tracker, target, reading, (line) => runtime.out.stdout(line), comments)) === 'read' ? EXIT.ok : EXIT.failed;
}

/**
 * `issue open --repo <owner/name> --title <text> --body-file <path> [--label <label,...>]` (T4860): opens one issue on
 * one of the team's repositories through its tracker (issues/open.ts), so a skill files an issue without the host's
 * tool. The title and body have the shape of every issue teamrig opens (sync/migrate.ts issueShape) and pass the
 * checks of any post (outside-text/post-gate.ts); each label must already be the repository's. An issue labelled design is assigned to
 * the team's design assignees, as `issue migrate` does; an assign that fails is reported and stops nothing. No task is
 * added: `teamrig add --issue` opens a task's own issue. Exit 1 when the open failed, else 0.
 */
export async function issueOpen(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const repo = requiredFlag(args.flags, 'repo');
  const labels = labelsOf(args.flags.get('label'), '--label');
  const checked = await checkedRepo(args, runtime, repo);
  const body = await bodyFileOf(requiredFlag(args.flags, 'body-file'), runtime, checked.config);
  const text = issueShape('the new issue', requiredFlag(args.flags, 'title'), body);
  if (!text.ok) {
    throw new RefusedError(text.error);
  }
  const posts: readonly Post[] = [
    { subject: '--title', kind: 'issue', text: text.value.title },
    { subject: '--body-file', kind: 'issue', text: text.value.body },
  ];
  const hosts = await hostsAfter(checked, runtime, posts.map((post) => checkedPost(checked, post)));
  if (hosts === undefined) {
    return EXIT.ok;
  }
  const say =(line: string): void => runtime.out.stdout(line);
  const opened = await openIssue(hosts.tracker, { repo, title: text.value.title, body: text.value.body, labels }, say);
  if (opened === undefined) {
    return EXIT.failed;
  }
  if (labels.includes(DESIGN_LABEL)) {
    // No task holds this issue, so no status push assigns it later: a failed assign says how to do it by hand.
    const design = issueAssigneesOf(checked.config).design;
    const shown = targetText(opened);
    (await assignDesign(hosts.tracker, opened, design, shown, `assign it with ${KIT_NAME} issue assign ${shown} --add ${design.join(',')}`)).forEach(say);
  }
  return EXIT.ok;
}

/** The issue or pull request the one positional names; refused when it names none. */
export function targetOf(args: ParsedArgs): IssueTarget {
  const text = onePositional(args, 'issue');
  const target = parseIssueTarget(text);
  if (target === undefined) {
    throw new RefusedError(`${text} names no issue or pull request: give it as owner/name#number, such as acme/web#7`);
  }
  return target;
}

/**
 * Runs `run` on the repository's hosts, `posts` already checked, behind the stale-write gate (T3211,
 * issues/stale-guard.ts): refused, writing nothing, unless each of `threads` is as the calling session last read it
 * (`issue read`); after the run, its marks move by what its writes did, so the session's next write there goes. Exit 1,
 * writing nothing, when a thread could not be read to check; exit 0, after an OFF line, while GitHub is off.
 */
async function gated(checked: CheckedRepo, runtime: CliRuntime, posts: readonly CheckedPost[], threads: readonly IssueTarget[], run: (hosts: Hosts) => Promise<ExitCode>): Promise<ExitCode> {
  const hosts = await hostsAfter(checked, runtime, posts);
  if (hosts === undefined) {
    return EXIT.ok;
  }
  const store = new SeenStore(runtime.files, checked.team.paths.seen);
  const guard = new StaleGuardTracker(hosts.tracker, await store.marks(checked.caller), runtime.clock.now());
  for (const thread of threads) {
    const stop = await guard.check(thread);
    if (stop?.kind === 'stale') {
      throw new RefusedError(`${stop.reason}; nothing was written`);
    }
    if (stop?.kind === 'failed') {
      runtime.out.stdout(`FAILED ${targetText(thread)}: ${stop.reason}; nothing was written`);
      return EXIT.failed;
    }
  }
  try {
    return await run({ ...hosts, tracker: guard });
  } finally {
    await store.keep(checked.caller, guard.kept());
  }
}

/**
 * `issue read <owner/name#n>` (T3211): reads one issue or pull request of the team's repositories whole and marks it
 * read for the calling session, so that session's writes on it (issue reply, edit, close, reopen, label, assign) go
 * while it stays as read here, and are refused, naming each change, once anyone else changes it. Prints its state,
 * title, labels, assignees, comment count, a pull request's head, base, commits and reviews, what changed since the
 * session's last read, and the command that shows its words. Exit 1 when the read failed or the tracker has no whole
 * read of a thread (tracker.threadReads), else 0.
 */
export async function issueRead(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const target = targetOf(args);
  const checked = await checkedRepo(args, runtime, target.repo);
  const hosts = await hostsAfter(checked, runtime, [], 'read');
  if (hosts === undefined) {
    return EXIT.ok;
  }
  const shown = targetText(target);
  const say = (line: string): void => runtime.out.stdout(line);
  const reads = hosts.tracker.threadReads;
  if (reads === undefined) {
    say(`FAILED ${shown}: ${hosts.tracker.name} cannot read a thread whole (tracker.threadReads); nothing was marked read`);
    return EXIT.failed;
  }
  const read = await reads.threadRead(target);
  if (read.kind !== 'read') {
    say(`FAILED ${shown}: ${read.kind === 'missing' ? 'the tracker has no such issue or pull request the key can see' : read.reason}; nothing was marked read`);
    return EXIT.failed;
  }
  const store = new SeenStore(runtime.files, checked.team.paths.seen);
  const ref = seenRef(target);
  const before = (await store.marks(checked.caller)).get(ref);
  const mark = markOf(read.read);
  readLines(target, read.read).forEach(say);
  const changes = before === undefined ? undefined : markChanges(before.mark, mark);
  say(changes === undefined ? '  first read of it by this session' : `  since your last read: ${changes.length === 0 ? 'nothing changed' : changes.join('; ')}`);
  await store.keep(checked.caller, [{ ref, at: runtime.clock.now(), mark }]);
  say(`MARKED ${shown}: your writes on it go while it stays as read here`);
  return EXIT.ok;
}

/** What `issue read` shows of a thread, each outside name on one plain line. */
function readLines(target: IssueTarget, read: ThreadRead): string[] {
  const kind = read.pull === null ? 'issue' : 'pull request';
  const names = (list: readonly string[]): string => (list.length === 0 ? 'none' : list.map(plainLine).join(', '));
  return [
    `READ ${targetText(target)}: ${kind}, ${read.state}, ${JSON.stringify(shownLine(read.title))}`,
    `  labels: ${names(read.labels)}`,
    `  assignees: ${names(read.assignees)}`,
    `  comments: ${read.comments}; body: ${lengthOf(read.body)} characters`,
    ...(read.pull === null
      ? []
      : [`  head ${read.pull.head.slice(0, 7)} on ${plainLine(read.pull.base)}: ${read.pull.commits} commits, ${read.pull.reviews} reviews, ${read.pull.reviewComments} review comments`]),
    `  its words: teamrig issue show ${targetText(target)}`,
  ];
}

/**
 * The hosts of `repo`, for a command that posts no text there, once the caller is on the team and the repository is one
 * of the team's; undefined, after an OFF line, while GitHub is off on the machine.
 */
export async function hostsFor(args: ParsedArgs, runtime: CliRuntime, repo: string): Promise<Hosts | undefined> {
  return hostsAfter(await checkedRepo(args, runtime, repo), runtime, []);
}

