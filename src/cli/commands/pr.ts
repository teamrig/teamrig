import { parseIssueTarget, targetText, type HeldRun, type IssueTarget, type PullStand } from '../../issues/host.ts';
import { printable } from '../../core/printable.ts';
import { holderOf } from '../../issues/status-push.ts';
import { pullCarry } from '../../merge/pull-carry.ts';
import { pullPathsOf } from '../../merge/pull-paths.ts';
import { approveHeldRuns, isHeadPrefix } from '../../merge/run-approve.ts';
import { answerNamesFullHead, approvedTaskOf, isFullCommitSha } from '../../register/approval.ts';
import type { Task } from '../../register/fold.ts';
import { pullConflicts } from '../../sync/pull-conflicts.ts';
import { githubWatcher } from '../../sync/watcher.ts';
import { answererClearance, clearanceText, sensitivePathsOf } from '../approval-clearance.ts';
import { onePositional, requiredFlag } from '../args.ts';
import { repoGlobsOf } from '../host.ts';
import type { Hosts } from '../issue-hosts.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { approversIn, sensitiveGlobsOf } from '../ship-approval.ts';
import type { ParsedArgs } from '../args.ts';
import { checkedRepo, gated, hostsAfter, type CheckedRepo } from './team-repo.ts';

/** A commit id as the report prints it. */
const SHORT_SHA = 7;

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

/** A held run as the report names it: its id and its workflow's name, which the pull request's author may have written. */
function runText(run: HeldRun): string {
  return `run ${String(run.id)} "${printable(run.name)}"`;
}

/**
 * `pr run-approve <owner/name#n> --head <sha>` (T3200): approves the CI runs the code host holds for a maintainer
 * because the pull request's author is new to the repository, with the token saved for the owner, so a session takes
 * an outside pull request through CI without the host's page. Behind the stale-write gate (`issue read` it first), and
 * only once the pull request is open at the head `--head` names and no file it changes sets what CI runs (the host's
 * CI files, package manifests, lockfiles, registry settings, [github.runApproveRefusePaths]); only its own
 * unprivileged runs of that head are approved (merge/run-approve.ts). A host without the capability
 * (codehost.run-approve) is refused. Exit 0 with an APPROVED line per run, 2 refused, 1 when a read or approval failed.
 */
export async function prRunApprove(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const text = onePositional(args, 'pull request');
  const target = parseIssueTarget(text);
  if (target === undefined) {
    throw new RefusedError(`${text} names no pull request: give it as owner/name#number, such as acme/web#7`);
  }
  const head = requiredFlag(args.flags, 'head').trim();
  if (!isHeadPrefix(head)) {
    throw new RefusedError(`--head ${printable(head)} is no commit id: give the pull request's head as you read it, 7 to 40 hex digits; nothing was written`);
  }
  const checked = await checkedRepo(args, runtime, target.repo);
  const name = targetText(target);
  return gated(checked, runtime, undefined, [target], async (hosts) => {
    const approvals = hosts.codeHost.runApprovals;
    if (approvals === undefined) {
      throw new RefusedError(`the code host of ${target.repo} holds no CI runs for approval (its connector lacks codehost.run-approve); nothing was written`);
    }
    const end = await approveHeldRuns(approvals, target, head, checked.config.github.runApproveRefusePaths);
    switch (end.kind) {
      case 'refused':
        throw new RefusedError(`${end.reason}; nothing was approved`);
      case 'failed':
        runtime.out.stderr(`FAILED ${name}: ${end.reason}`);
        for (const run of end.approved) {
          runtime.out.stderr(`  approved before it: ${runText(run)}`);
        }
        return EXIT.failed;
      case 'approved':
        for (const run of end.runs) {
          runtime.out.stdout(`APPROVED ${name} at ${end.head.slice(0, SHORT_SHA)}: ${runText(run)}`);
        }
        if (end.passed > 0) {
          runtime.out.stdout(`  left ${String(end.passed)} held run(s) of that commit: privileged, or not the pull request's own`);
        }
        return EXIT.ok;
    }
  });
}

/** Which write a landing makes: an approving review, or the landing itself. */
type LandingStep = 'approve' | 'merge';

/**
 * A pull request cleared for its step (the hosts to write through, where it stood when read and, when its live head is
 * not the approved one, the approved head with the work commits it carried there; `answered` says how the answerer's
 * route cleared it, undefined on a leader's approval), or the exit of a landing that ends before any write.
 */
type Clearing =
  | {
      readonly kind: 'cleared';
      readonly target: IssueTarget;
      readonly hosts: Hosts;
      readonly pull: PullStand;
      readonly carried: Carried | undefined;
      readonly answered: string | undefined;
    }
  | { readonly kind: 'ended'; readonly code: ExitCode };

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
 * only low-risk paths (owner order, T3448). It writes only once every gate in clearedPull passes. `--check` prints
 * what it would do and writes nothing. Exit 2 when refused, 1 when the host failed, else 0.
 */
export async function prApprove(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  return land(args, runtime, 'approve');
}

/**
 * `pr merge <owner/name#n> --head <sha> [--check]` (T4817): lands one pull request of the team's repositories, through
 * its repository's merge queue when it has one, else merged by rebase, both pinned to the head read, so GitHub
 * refuses it if the head moved. The same gates as `pr approve` (an approved head carries to the same work rebased,
 * T5117), plus no conflicts, not queued already and the live head's checks all passed: an admin token may bypass the
 * branch's own required checks, so this gate does not leave them to GitHub (T4958 C3). Exit 2 when refused, 1 when
 * the host failed, else 0.
 */
export async function prMerge(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  return land(args, runtime, 'merge');
}

async function land(args: ParsedArgs, runtime: CliRuntime, step: LandingStep): Promise<ExitCode> {
  const say = (line: string): void => runtime.out.stdout(line);
  const cleared = await clearedPull(args, runtime, step);
  if (cleared.kind === 'ended') {
    return cleared.code;
  }
  const { target, hosts, pull, carried, answered } = cleared;
  const name = targetText(target);
  const head = pull.head.slice(0, SHORT_SHA);
  if (answered !== undefined) {
    say(`CLEARED ${name} at ${head}: ${answered}`);
  }
  if (carried !== undefined) {
    const count = carried.commits === 1 ? '1 commit' : `${String(carried.commits)} commits`;
    say(`CARRIED ${name} at ${head}: it carries the approved ${carried.approved.slice(0, 9)}'s ${count}, patch for patch, onto a newer base`);
  }
  if (args.switches.has('check')) {
    const would = step === 'approve' ? 'approve' : pull.mergeQueue ? 'add to the merge queue' : 'merge by rebase';
    say(`CHECK ${name} at ${head}: every gate passes, so pr ${step} would ${would} it; nothing was written`);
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
  const landed = await hosts.codeHost.landPull(target, pull);
  if (landed.kind === 'failed') {
    runtime.out.stderr(`FAILED ${name}: ${landed.reason}`);
    return EXIT.failed;
  }
  say(landed.kind === 'enqueued' ? `ENQUEUED ${name} at ${head}: it lands once the merge queue's checks pass` : `MERGED ${name} at ${head}`);
  return EXIT.ok;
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
 * Refused or failed, it writes nothing.
 */
async function clearedPull(args: ParsedArgs, runtime: CliRuntime, step: LandingStep): Promise<Clearing> {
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
  const hosts = await hostsAfter(checked, runtime, undefined);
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
  const standing = standRefusal(read.pull, step);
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
  if (read.pull.head === given) {
    return { kind: 'cleared', target, hosts, pull: read.pull, carried: undefined, answered: undefined };
  }
  const carry = await pullCarry(hosts.codeHost, target, read.pull, given);
  switch (carry.kind) {
    case 'failed':
      runtime.out.stderr(`FAILED ${name}: ${carry.reason}; nothing was written`);
      return { kind: 'ended', code: EXIT.failed };
    case 'refused':
      throw new RefusedError(`${name}: ${carry.reason}; nothing was written`);
    case 'carried':
      return { kind: 'cleared', target, hosts, pull: read.pull, carried: { approved: given, commits: carry.commits }, answered: undefined };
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
  return { kind: 'cleared', target, hosts, pull, carried: undefined, answered: clearanceText(clearance) };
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

/** Why the pull request as read may not take `step`, or undefined when it may; its head is pullCarry's to judge. */
function standRefusal(pull: PullStand, step: LandingStep): string | undefined {
  if (pull.state !== 'open') {
    return `it is ${pull.state}`;
  }
  if (pull.draft) {
    return 'it is a draft';
  }
  if (pull.base !== pull.defaultBranch) {
    return `it targets ${pull.base}, not the default branch ${pull.defaultBranch}`;
  }
  if (step === 'merge' && pull.conflicts) {
    return `it conflicts with ${pull.base}: its author rebases it first`;
  }
  if (step === 'merge' && pull.queued) {
    return 'it is already in the merge queue';
  }
  if (step === 'merge' && pull.checks !== 'passing') {
    return pull.checks === 'none' ? 'its head has no checks: a merge needs them run and passed' : `its head's checks are ${pull.checks}: a merge needs them all passed`;
  }
  return undefined;
}
