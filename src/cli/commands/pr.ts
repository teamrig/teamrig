import { parseIssueTarget, targetText, type IssueTarget, type PullStand } from '../../issues/host.ts';
import { printable } from '../../core/printable.ts';
import { MS_PER_MINUTE } from '../../core/time.ts';
import { holderOf } from '../../issues/status-push.ts';
import { ownerApprovalVerdict, type CarryRule } from '../../merge/owner-approval.ts';
import { pullCarry } from '../../merge/pull-carry.ts';
import { pullPathsOf } from '../../merge/pull-paths.ts';
import { followQueue, type QueueEnd } from '../../merge/queue-follow.ts';
import { answerNamesFullHead, approvedTaskOf, isFullCommitSha } from '../../register/approval.ts';
import type { Task } from '../../register/fold.ts';
import { pullConflicts } from '../../sync/pull-conflicts.ts';
import { githubWatcher } from '../../sync/watcher.ts';
import { answererClearance, clearanceText, sensitivePathsOf } from '../approval-clearance.ts';
import { onePositional, requiredFlag, UsageError } from '../args.ts';
import { repoGlobsOf } from '../host.ts';
import { ownerProofReader, teamProofState } from '../owner-proof-act.ts';
import type { Hosts } from '../issue-hosts.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { approversIn, sensitiveGlobsOf } from '../ship-approval.ts';
import type { ParsedArgs } from '../args.ts';
import { checkedRepo, hostsAfter, type CheckedRepo } from './team-repo.ts';

/** A commit id as the report prints it. */
const SHORT_SHA = 7;

/** How long `pr merge` follows a queued pull request unless `--wait` says otherwise: long enough for a drop at entry, short enough for a session's shell. */
const DEFAULT_WAIT_MINUTES = 1;

/** The longest `--wait`: past two hours a queue is stuck, and following it longer tells no more. */
const MAX_WAIT_MINUTES = 120;

/**
 * `pr conflicts <owner/name#n> [--base <branch>]` (T2693): in a clone of the pull request's repository, fetches the
 * pull request's head and prints the files it conflicts on against the newest base (default origin's default
 * branch), for the comment an outside author needs or the work a team pull request's owner must redo. It changes no local
 * branch or file of the clone and writes nothing to GitHub. Exit 0 with a CONFLICTS or CLEAN line, 1 when git
 * failed.
 */
export async function prConflicts(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const text = onePositional(args, 'pull request');
  const target = parseIssueTarget(text);
  if (target === undefined) {
    throw new RefusedError(`${text} names no pull request: give it as owner/name#number, such as acme/web#7`);
  }
  const say = (line: string): void => runtime.out.stdout(line);
  const found = pullConflicts(runtime.pulls, runtime.cwd, target, args.flags.get('base'));
  const name = targetText(target);
  switch (found.kind) {
    case 'failed':
      runtime.out.stderr(`FAILED ${name}: ${found.reason}`);
      return EXIT.failed;
    case 'clean':
      say(`CLEAN ${name} (head ${found.headSha.slice(0, SHORT_SHA)}) merges into ${found.base} (${found.baseSha.slice(0, SHORT_SHA)}) with no conflict`);
      return EXIT.ok;
    case 'conflicts': {
      const count = found.files.length === 1 ? '1 file' : `${found.files.length} files`;
      say(`CONFLICTS ${name} (head ${found.headSha.slice(0, SHORT_SHA)}) against ${found.base} (${found.baseSha.slice(0, SHORT_SHA)}): ${count}`);
      // The file names are the pull request author's: escaped, a newline or ESC in one cannot forge a line or reach the terminal.
      for (const file of found.files) {
        say(`  ${printable(file)}`);
      }
      say(`To land it: rebase its branch onto ${found.base} and resolve these files.`);
      return EXIT.ok;
    }
  }
}

/** Which write a landing makes: an approving review, or the landing itself. */
type LandingStep = 'approve' | 'merge';

/**
 * A pull request cleared for its step (the checked team and the task holding it, the hosts to write through, where it
 * stood when read and, when its live head is not the approved one, the approved head with the work commits it carried
 * there; `answered` says how the answerer's route cleared it, undefined on a leader's approval; `ownerKey` names the
 * owner key that signed the task's owner approval, undefined when there was none to weigh), or the exit of a landing
 * that ends before any write.
 */
type Clearing = Cleared | { readonly kind: 'ended'; readonly code: ExitCode };

interface Cleared {
  readonly kind: 'cleared';
  readonly checked: CheckedRepo;
  readonly task: Task;
  readonly target: IssueTarget;
  readonly hosts: Hosts;
  readonly pull: PullStand;
  readonly carried: Carried | undefined;
  readonly answered: string | undefined;
  readonly ownerKey: string | undefined;
}

/** The approved head an approval carried from, and how many work commits it carried patch for patch (T5117). */
interface Carried {
  readonly approved: string;
  readonly commits: number;
}

/**
 * `pr approve <owner/name#n> --head <sha> [--check]` (T4817): approves one pull request of the team's repositories at
 * its live head, so the session holding its task can review an outside pull request on GitHub with no person's hand.
 * `--head` is the head the approval names; a live head past it is approved only when it is that head rebased, the
 * same work commits patch for patch (T5117). The team's answerer needs no leader's approval of a head that touches
 * only low-risk paths (owner order, T3448). With the owner proof on, a task that waited on the owner's approval also
 * needs the owner's signed approve of a commit the head carries (T7421). It writes only once every gate in
 * clearedPull passes. `--check` prints what it would do and writes nothing. Exit 2 when refused, 1 when the host failed, else 0.
 */
export async function prApprove(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  return land(args, runtime, 'approve');
}

/**
 * `pr merge <owner/name#n> --head <sha> [--wait <minutes>] [--check]` (T4817): lands one pull request of the team's repositories, through
 * its repository's merge queue when it has one, else merged by rebase, both pinned to the head read, so GitHub
 * refuses it if the head moved. The same gates as `pr approve` (an approved head carries to the same work rebased,
 * T5117; the owner's signed approval holds, T7421), plus no conflicts, not queued already and the live head's checks all passed: an admin token may bypass the
 * branch's own required checks, so this gate does not leave them to GitHub (T4958 C3). One that entered the queue is
 * followed for `--wait` minutes (T5372), so a drop is seen here and not hours later; one queued already is followed the
 * same way when `--wait` is given, with nothing written. Exit 2 when refused, 1 when the
 * host failed or the pull request left the queue unmerged, else 0.
 */
export async function prMerge(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  // Read before any gate or write: a bad value must not leave a pull request queued and unfollowed.
  return land(args, runtime, 'merge', waitMinutesOf(args));
}

async function land(args: ParsedArgs, runtime: CliRuntime, step: LandingStep, waitMinutes = 0): Promise<ExitCode> {
  const say = (line: string): void => runtime.out.stdout(line);
  const cleared = await clearedPull(args, runtime, step);
  if (cleared.kind === 'ended') {
    return cleared.code;
  }
  const { task, target, hosts, pull, carried, answered, ownerKey } = cleared;
  const name = targetText(target);
  const head = pull.head.slice(0, SHORT_SHA);
  if (ownerKey !== undefined) {
    say(`owner approval of ${task.id}: proved by owner key ${ownerKey}`);
  }
  if (answered !== undefined) {
    say(`CLEARED ${name} at ${head}: ${answered}`);
  }
  if (carried !== undefined) {
    const count = carried.commits === 1 ? '1 commit' : `${String(carried.commits)} commits`;
    say(`CARRIED ${name} at ${head}: it carries the approved ${carried.approved.slice(0, 9)}'s ${count}, patch for patch, onto a newer base`);
  }
  if (args.switches.has('check')) {
    say(`CHECK ${name} at ${head}: every gate passes, so pr ${step} would ${wouldDo(step, pull)}; nothing was written`);
    return EXIT.ok;
  }
  if (step === 'approve') {
    const end = await hosts.codeHost.approvePull(target, pull.head);
    if (end.kind === 'failed') {
      runtime.out.stderr(`FAILED ${name}: ${end.reason}`);
      return EXIT.failed;
    }
    say(`APPROVED ${name} at ${head}`);
    return EXIT.ok;
  }
  const follow = async (): Promise<ExitCode> => {
    const end = await followQueue({
      queued: pull,
      read: () => hosts.codeHost.pullStand(target),
      clock: runtime.clock,
      sleep: runtime.sleep,
      waitMs: waitMinutes * MS_PER_MINUTE,
    });
    return sayQueueEnd(runtime, end, { name, head, waitMinutes });
  };
  if (pull.queued) {
    say(`QUEUED ${name} at ${head}: it is in the merge queue already, so it is only followed`);
    return follow();
  }
  const landed = await hosts.codeHost.landPull(target, pull);
  if (landed.kind === 'failed') {
    runtime.out.stderr(`FAILED ${name}: ${landed.reason}`);
    return EXIT.failed;
  }
  if (landed.kind !== 'enqueued') {
    say(`MERGED ${name} at ${head}`);
    return EXIT.ok;
  }
  say(`ENQUEUED ${name} at ${head}: it lands once the merge queue's checks pass`);
  return waitMinutes === 0 ? EXIT.ok : follow();
}

/** What `step` would do to the pull request as read, for `--check`. */
function wouldDo(step: LandingStep, pull: PullStand): string {
  if (step === 'approve') {
    return 'approve it';
  }
  if (pull.queued) {
    return 'follow it in the merge queue';
  }
  return pull.mergeQueue ? 'add it to the merge queue' : 'merge it by rebase';
}

/** True when `--wait` itself asks to follow: the default wait follows only what this command queued. */
function asksToFollow(args: ParsedArgs): boolean {
  return args.flags.has('wait') && waitMinutesOf(args) > 0;
}

/** The minutes `--wait` gives a queued pull request to land, DEFAULT_WAIT_MINUTES unless given; 0 follows it not at all. */
function waitMinutesOf(args: ParsedArgs): number {
  const text = args.flags.get('wait');
  if (text === undefined) {
    return DEFAULT_WAIT_MINUTES;
  }
  const minutes = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(minutes <= MAX_WAIT_MINUTES)) {
    throw new UsageError(`--wait is a whole number of minutes from 0 (do not follow it) to ${String(MAX_WAIT_MINUTES)}`);
  }
  return minutes;
}

/** The pull request a follow was about, as its lines name it. */
interface Followed {
  readonly name: string;
  readonly head: string;
  readonly waitMinutes: number;
}

/**
 * Prints how the followed pull request ended and gives its exit: 0 once merged or still on its way, since the queue
 * goes on without this command, 1 when it left the queue unmerged. The host's own words are escaped.
 */
function sayQueueEnd(runtime: CliRuntime, end: QueueEnd, followed: Followed): ExitCode {
  const { name, head, waitMinutes } = followed;
  switch (end.kind) {
    case 'merged':
      runtime.out.stdout(`MERGED ${name} at ${head}`);
      return EXIT.ok;
    case 'waiting': {
      const unread = end.unread === undefined ? '' : ` (its last read failed: ${printable(end.unread)})`;
      runtime.out.stdout(`WAITING ${name} at ${head}: not landed after ${String(waitMinutes)} min${unread}; the merge queue goes on, so check it again later`);
      return EXIT.ok;
    }
    case 'dropped': {
      const reason = end.reason === null ? 'the code host gives no reason' : printable(end.reason);
      runtime.out.stderr(`DROPPED ${name} at ${head} from the merge queue: ${reason}; rebase the branch if it conflicts, else read the failed checks of its merge queue run, then run pr merge again`);
      return EXIT.failed;
    }
    case 'moved':
      runtime.out.stderr(`MOVED ${name}: its head is now ${end.head.slice(0, SHORT_SHA)}, not the queued ${head}; read the new head, then run pr merge again`);
      return EXIT.failed;
    case 'closed':
      runtime.out.stderr(`CLOSED ${name} at ${head}: it was closed unmerged`);
      return EXIT.failed;
  }
}

/**
 * The pull request `args` names once every gate of a landing passes, reads before any write: the caller on the team
 * and the repository the team's; one task holding the pull request, owned by the caller (only a change's owner lands
 * it); that task approved by the caller's leader with a note naming `--head` in full, all 40 hex digits (an approval
 * covers only the head it names, T2788), which a root team's lead needs from no one; and the pull request open, no
 * draft, on its default branch, its live head either `--head` or that head rebased onto a newer base with the same
 * work commits, patch for patch (pullCarry, T5117). A merge also needs no conflicts, not queued already and its live
 * head's checks passed (pending, failing or none is refused). With no leader's approval naming `--head`, the team's
 * answerer (`githubWatcher`) may clear its own task's pull request instead (owner order, T3448): see answererCleared.
 * Ended with exit 0, after an OFF line, while GitHub is off on this machine, and with exit 1 when the read failed.
 * Refused or failed, it writes nothing. Once cleared, the owner's own approval of the task is weighed as merge weighs
 * it (see ownerApproved).
 */
async function clearedPull(args: ParsedArgs, runtime: CliRuntime, step: LandingStep): Promise<Clearing> {
  const cleared = await registerCleared(args, runtime, step);
  return cleared.kind === 'ended' ? cleared : ownerApproved(runtime, cleared);
}

/**
 * The cleared pull request once the owner's approval of its task holds for its live head (T7421, ownerApprovalVerdict,
 * as merge and deploy weigh it): with the owner proof off, or a task that never waited on approval:<owner>, there is
 * nothing to weigh; else the latest Decided must be the owner's signed approve of a commit the live head is, or carries
 * patch for patch (pullCarry, failing closed: a code host it cannot read refuses). Refused, it writes nothing.
 */
async function ownerApproved(runtime: CliRuntime, cleared: Cleared): Promise<Clearing> {
  const { checked, task, target, hosts, pull } = cleared;
  const { config, team } = checked;
  const setup = { team: team.paths.team, owner: config.register.ownerSource, state: await teamProofState(runtime, team.paths, config) };
  const carry: CarryRule = async (approved) => {
    if (approved === pull.head) return undefined;
    const carried = await pullCarry(hosts.codeHost, target, pull, approved);
    return carried.kind === 'carried' ? undefined : carried.reason;
  };
  const verdict = await ownerApprovalVerdict(setup, ownerProofReader(runtime, team.paths, config), task, carry);
  switch (verdict.kind) {
    case 'clear':
      return cleared;
    case 'proved':
      return { ...cleared, ownerKey: verdict.keyId };
    case 'refused':
      throw new RefusedError(`${targetText(target)}: owner approval of ${task.id} does not hold for ${pull.head.slice(0, SHORT_SHA)}: ${verdict.reason}; nothing was written`);
  }
}

/** The pull request once the register's approvals and the code host's stand clear it (see clearedPull). */
async function registerCleared(args: ParsedArgs, runtime: CliRuntime, step: LandingStep): Promise<Clearing> {
  const text = onePositional(args, 'pull request');
  const target = parseIssueTarget(text);
  if (target === undefined) {
    throw new RefusedError(`${text} names no pull request: give it as owner/name#number, such as acme/web#7`);
  }
  const given = requiredFlag(args.flags, 'head').trim().toLowerCase();
  if (!isFullCommitSha(given)) {
    throw new RefusedError(`--head ${given} is no full commit sha: give the head the approval names, all 40 hex digits`);
  }
  const name = targetText(target);
  const checked = await checkedRepo(args, runtime, target.repo);
  const task = ownTask(target, (await checked.team.register.snapshot()).state.tasks.values(), checked.caller);
  const approvers = approversIn(checked.team.paths.team, checked.config, checked.caller, checked.team.above);
  const leaderApproved = approvers.length === 0 || approvedTaskOf([task], checked.caller, approvers) !== undefined;
  const answerer = approvers.length > 0 && checked.caller === githubWatcher(checked.config);
  if (!leaderApproved && !answerer) {
    throw new RefusedError(`${task.id} has no approval of ${approvers.join(' or ')}: set it waiting approval:${approvers[0] ?? ''} with a note naming the head ${given}; nothing was written`);
  }
  const hosts = await hostsAfter(checked, runtime, []);
  if (hosts === undefined) {
    return { kind: 'ended', code: EXIT.ok };
  }
  const read = await hosts.codeHost.pullStand(target);
  if (read.kind === 'failed') {
    runtime.out.stderr(`FAILED ${name}: ${read.reason}; nothing was written`);
    return { kind: 'ended', code: EXIT.failed };
  }
  if (read.kind === 'missing') {
    throw new RefusedError(`${target.repo} has no pull request #${target.number} this access can see; nothing was written`);
  }
  const standing = standRefusal(read.pull, step, asksToFollow(args));
  if (standing !== undefined) {
    throw new RefusedError(`${name}: ${standing}; nothing was written`);
  }
  const leaderNamesHead = approvers.length === 0 || (leaderApproved && answerNamesFullHead(task, given));
  if (!leaderNamesHead && answerer) {
    return answererCleared({ checked, runtime, hosts, target, pull: read.pull, task, given, approvers });
  }
  if (!leaderNamesHead) {
    throw new RefusedError(`${name}: the approval of ${task.id} does not name the head ${given} in full: ask for an approval naming all 40 hex digits of that head; nothing was written`);
  }
  const found = { kind: 'cleared', checked, task, target, hosts, pull: read.pull, carried: undefined, answered: undefined, ownerKey: undefined } as const;
  if (read.pull.head === given) {
    return found;
  }
  const carry = await pullCarry(hosts.codeHost, target, read.pull, given);
  switch (carry.kind) {
    case 'failed':
      runtime.out.stderr(`FAILED ${name}: ${carry.reason}; nothing was written`);
      return { kind: 'ended', code: EXIT.failed };
    case 'refused':
      throw new RefusedError(`${name}: ${carry.reason}; nothing was written`);
    case 'carried':
      return { ...found, carried: { approved: given, commits: carry.commits } };
  }
}

/** What the answerer's route reads: the checked caller, the pull request as read, its task, `--head` and the caller's leaders. */
interface AnswererLanding {
  readonly checked: CheckedRepo;
  readonly runtime: CliRuntime;
  readonly hosts: Hosts;
  readonly target: IssueTarget;
  readonly pull: PullStand;
  readonly task: Task;
  readonly given: string;
  readonly approvers: readonly string[];
}

/**
 * The answerer's clearance of its own task's pull request, which no leader approved naming `--head` (owner order,
 * T3448): only at the live head itself (an approval carries over a rebase, the answerer's own reading does not), and
 * only by every path the head's commits change (pullPathsOf, failing closed). A head touching only low-risk paths
 * (`pushGuard.lowRiskPaths`, none matching sensitiveGlobsOf with the hosts' repository globs) is cleared alone; a
 * sensitive one needs the security reviewer's approval of the task naming the head in full, as answererClearance
 * rules. No open-branch overlap is read: an outside pull request that overlaps a session's branch costs that session a
 * rebase, not a safety gate.
 */
async function answererCleared(landing: AnswererLanding): Promise<Clearing> {
  const { checked, runtime, hosts, target, pull, task, given, approvers } = landing;
  const name = targetText(target);
  if (pull.head !== given) {
    throw new RefusedError(
      `${name}: its head is ${pull.head.slice(0, 9)}, not ${given.slice(0, 9)}: the answerer clears only the live head it read, so read that head's change and give it as --head; nothing was written`,
    );
  }
  const found = pullPathsOf(await hosts.codeHost.pullWork(target, pull.base, given), `its head ${given.slice(0, 9)} over ${pull.base}`);
  if (found.kind === 'failed') {
    runtime.out.stderr(`FAILED ${name}: ${found.reason}; nothing was written`);
    return { kind: 'ended', code: EXIT.failed };
  }
  if (found.kind === 'refused') {
    throw new RefusedError(`${name}: ${found.reason}; nothing was written`);
  }
  const { config, caller } = checked;
  const sensitive = sensitivePathsOf(found.paths, { lowRisk: config.pushGuard.lowRiskPaths, sensitive: sensitiveGlobsOf(config, repoGlobsOf(runtime)) });
  const unapproved = `${task.id} has no approval of ${approvers.join(' or ')} naming ${given} in full`;
  // No overlaps on purpose: an outside pull request is no session's branch, so none is read here; the ship merge of a
  // session's own branch reads its open-branch overlaps.
  const change = { paths: found.paths.length, sensitive, overlaps: [] };
  const clearance = answererClearance({ caller, securityReviewer: config.roles.securityReviewer }, task, given, unapproved, change, answerNamesFullHead);
  if (clearance.kind === 'refused') {
    throw new RefusedError(`${name}: ${clearance.reason}; nothing was written`);
  }
  return { kind: 'cleared', checked, task, target, hosts, pull, carried: undefined, answered: clearanceText(clearance), ownerKey: undefined };
}

/** The one task holding `target`, refused when none or several do, or when it is another session's. */
function ownTask(target: IssueTarget, tasks: Iterable<Task>, caller: string): Task {
  const name = targetText(target);
  const holder = holderOf(target, tasks);
  if (holder === undefined) {
    throw new RefusedError(`no task holds ${name}: add the task with --ref gh:${target.repo}#${target.number}, set it waiting on your leader's approval naming the head; nothing was written`);
  }
  if (holder.kind === 'shared') {
    throw new RefusedError(`${holder.tasks.join(', ')} all hold ${name}, so no one task's approval speaks for it: finish or drop all but one; nothing was written`);
  }
  if (holder.task.owner !== caller) {
    throw new RefusedError(`${holder.task.id}, which holds ${name}, is ${holder.task.owner}'s: only the session that owns a change lands it; nothing was written`);
  }
  return holder.task;
}

/**
 * Why the pull request as read may not take `step`, or undefined when it may; its head is pullCarry's to judge. With
 * `follow`, one in the merge queue already passes: it is only read from there on, so the queue judges the rest.
 */
function standRefusal(pull: PullStand, step: LandingStep, follow: boolean): string | undefined {
  if (pull.state !== 'open') {
    return `it is ${pull.state}`;
  }
  if (pull.draft) {
    return 'it is a draft';
  }
  if (pull.base !== pull.defaultBranch) {
    return `it targets ${pull.base}, not the default branch ${pull.defaultBranch}`;
  }
  if (step === 'merge' && pull.queued) {
    return follow ? undefined : 'it is already in the merge queue: give --wait <minutes> to follow it there';
  }
  if (step === 'merge' && pull.conflicts) {
    return `it conflicts with ${pull.base}: its author rebases it first`;
  }
  if (step === 'merge' && pull.checksHead !== pull.head) {
    return `the checks the code host gave are of commit ${pull.checksHead.slice(0, 9)}, not its head ${pull.head.slice(0, 9)}: a merge needs the head's own, so run it again once the host shows them`;
  }
  if (step === 'merge' && pull.checks !== 'passing') {
    return pull.checks === 'none' ? 'its head has no checks: a merge needs them run and passed' : `its head's checks are ${pull.checks}: a merge needs them all passed`;
  }
  return undefined;
}
