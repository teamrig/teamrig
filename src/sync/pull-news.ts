import { plainLine } from '../core/printable.ts';
import { formatUtcMinute, MS_PER_HOUR } from '../core/time.ts';
import type { FailedJob, HostPull, PullChecks, PullMergeable, PullReview } from '../issues/pull.ts';
import { branchTaskIn, shownLine, storedText } from '../outside-text/gateway.ts';
import type { OutsideText } from '../outside-text/outside-text.ts';
import type { ImportInput } from '../register/policy.ts';
import { cut } from '../register/views.ts';
import { isOutsidePerson } from './contributors.ts';
import { cutTitle, issuePriority, issueRef, type ImportRules } from './map.ts';
import type { SyncStep } from './plan.ts';
import { isInsideAuthor, isOurAuthor, type OurLogins } from './trust.ts';

/**
 * The pull request monitor's decisions, kept pure: what happened to a repository's pull requests between two reads
 * (`pullEvents`, from what the last read marked), and the inbox line one session gets for its share of it
 * (`pullNewsText`, which also says whether the news wakes it).
 */

/** What the last read saw of one open pull request: the three things whose change is news, and whether a log read is owed. */
export interface PullMark {
  readonly number: number;
  readonly mergeable: PullMergeable;
  readonly checks: PullChecks;
  readonly review: PullReview;
  /**
   * A failed job's log was not out yet, so the next read that sees its checks fail tries again (ci-excerpt.ts, T5091).
   * Checks of the same head turning pending keep it, as their failing again is not told again.
   */
  readonly logOwed?: true;
  /** The head commit whose failing checks were told, and the ids of the failed jobs told for it (T8209). */
  readonly told?: { readonly head: string; readonly jobs: readonly number[] };
  /** How it was on its way to landing; left out when it was not (`landingStep`). */
  readonly landing?: LandingMark;
}

/** A pull request on its way to landing, as the last read saw it: in the merge queue, or a person's auto-merge on. */
export interface LandingMark {
  /** The head commit that was to land. */
  readonly head: string;
  readonly queued?: true;
  /** When a person switched its auto-merge on, an ISO time. */
  readonly autoAt?: string;
  /** The last read found it off its way, still open at the same head: the next read tells it, unless it landed meanwhile. */
  readonly gone?: true;
}

/**
 * What the monitor keeps of one repository between reads: the newest change time it has read (an ISO time; undefined
 * while the repository had no pull request at all), and a mark per open pull request.
 */
export interface PullWatch {
  readonly cursor: string | undefined;
  readonly open: readonly PullMark[];
}

/** What happened to a pull request between two reads. */
export type PullEventKind = 'opened' | 'merged' | 'closed' | 'conflict' | 'checks-failing' | 'ci-log' | 'checks-passing' | 'approved' | 'changes-requested' | LandingEventKind;

/** News of a pull request that was on its way to landing (`landingStep`). */
type LandingEventKind = 'dropped' | 'landing-moved' | 'landing-unapproved';

export interface PullEvent {
  readonly kind: PullEventKind;
  readonly pull: HostPull;
  /** For failing checks of a session's own pull request: the file its failed jobs' log ends went to (ci-excerpt.ts). */
  readonly ci?: CiExcerpt;
  /** The jobs its failing checks come down to, each cancelled before any step ran: nothing to fix, so it never wakes. */
  readonly untaken?: readonly OutsideText[];
  /** A copy of the event for a session that only follows the pull request (`eventsByRecipient`): it never wakes. */
  readonly followed?: true;
}

/** Where a pull request's failed jobs' log ends were written, and each job's name and failed step (undefined when unread). */
export interface CiExcerpt {
  readonly file: string;
  readonly jobs: readonly { readonly name: OutsideText; readonly step: OutsideText | undefined }[];
  /** Some log was not out yet: a `ci-log` event follows once it is read. */
  readonly waiting?: true;
}

/** The events since the last read, and what the next read compares with. */
export interface PullStep {
  readonly events: readonly PullEvent[];
  readonly after: PullWatch;
}

/** What a pull request that just opened is compared with, so one opened already conflicting or failing says so. */
const FRESH = { mergeable: 'mergeable', checks: 'none', review: 'none' } as const;

/**
 * What happened between the last read (`before`) and this one: `open`, every open pull request, and `changed`, those
 * in any state changed since the last read's cursor, each newest change first (the code host's HostPulls reads).
 *
 * With no `before` (the first read of a repository) nothing is news: it only marks, so the history is never replayed.
 * An open one with no mark opened since the cursor, unless it was opened before it (reopened, or past an open read
 * cut at its limit): that one is marked silently. A conflict or a review state is news when it starts, never again
 * while it lasts; failing checks once per head commit and failed job (`failureStep`); checks turning passing from
 * failing or pending (a CI run that ended green) are
 * news too, from none (no run seen) not; GitHub's `unknown` mergeable (not worked out yet) keeps the last known value. A
 * merged or closed one is news when it was marked open, or ended after the cursor. A mark of one neither open nor
 * ended in this read is dropped, as an open read cut at its limit leaves it out; it marks again silently when read.
 * A mark that owes a log read gives `ci-log` while its checks still fail, for ci-excerpt.ts to read or put off again,
 * unless they are told as a new failure, whose own log read covers it; the new mark owes nothing until `owingLogs`
 * says so, but for one whose checks are pending meanwhile. One that was on its way to landing and is no more, or can
 * no longer land as it is, is news by `landingStep`.
 */
export function pullEvents(before: PullWatch | undefined, open: readonly HostPull[], changed: readonly HostPull[]): PullStep {
  const marks = new Map((before?.open ?? []).map((mark) => [mark.number, mark]));
  const ended = new Map<number, HostPull>();
  for (const pull of changed) {
    if (pull.state !== 'open' && !ended.has(pull.number)) {
      ended.set(pull.number, pull);
    }
  }
  const events: PullEvent[] = [];
  const after: PullMark[] = [];
  for (const pull of open) {
    if (ended.has(pull.number)) {
      continue;
    }
    const mark = marks.get(pull.number);
    const fresh = mark === undefined && before !== undefined && isAfter(pull.createdAt, before.cursor);
    if (fresh) {
      events.push({ kind: 'opened', pull });
    }
    const last = mark ?? (fresh ? { number: pull.number, ...FRESH } : undefined);
    const failure = failureStep(last, pull);
    const landing = landingStep(last, pull);
    const now: PullMark = { number: pull.number, mergeable: pull.mergeable === 'unknown' ? (last?.mergeable ?? 'unknown') : pull.mergeable, checks: pull.checks, review: pull.review, ...failure.kept, ...landing.kept };
    if (last !== undefined) {
      events.push(...[...changes(last, now, failure.starts), ...landing.news].map((kind) => ({ kind, pull })));
      if (last.logOwed === true && now.checks === 'failing' && !failure.starts) {
        events.push({ kind: 'ci-log', pull });
      }
    }
    after.push(now);
  }
  if (before !== undefined) {
    for (const pull of ended.values()) {
      if (marks.has(pull.number) || isAfter(pull.mergedAt ?? pull.closedAt ?? pull.updatedAt, before.cursor)) {
        events.push({ kind: pull.state === 'merged' ? 'merged' : 'closed', pull });
      }
    }
  }
  return { events, after: { cursor: newest([...open, ...changed].map((pull) => pull.updatedAt), before?.cursor), open: after } };
}

/** `watch` of `repo` with the marks of the pull requests in `owed` (their refs) owing a log read. */
export function owingLogs(repo: string, watch: PullWatch, owed: ReadonlySet<string>): PullWatch {
  return { ...watch, open: watch.open.map((mark) => (owed.has(issueRef(repo, mark.number)) ? { ...mark, logOwed: true } : mark)) };
}

/**
 * `news` (each session's events) without what another sync told since this one read the state it compared with:
 * `told` is the watch of each repository as the state holds it now, under the lock. An event stays while the same
 * pull request compared with that watch is still that news, so an unchanged state drops nothing. A session left with
 * no event is left out.
 */
export function untoldNews(news: ReadonlyMap<string, readonly PullEvent[]>, told: ReadonlyMap<string, PullWatch>): ReadonlyMap<string, readonly PullEvent[]> {
  return new Map([...news].map(([to, events]) => [to, events.flatMap((event) => untoldEvent(event, told.get(event.pull.repo)))] as const).filter(([, events]) => events.length > 0));
}

/** `event` while `watch` does not show it told; a failure whose log the other sync said would follow becomes that log's line. */
function untoldEvent(event: PullEvent, watch: PullWatch | undefined): PullEvent[] {
  if (watch === undefined) {
    return [event];
  }
  const { pull } = event;
  const still = (pull.state === 'open' ? pullEvents(watch, [pull], []) : pullEvents(watch, [], [pull])).events.map(({ kind }) => kind);
  if (still.includes(event.kind)) {
    return [event];
  }
  const logRead = event.kind === 'checks-failing' && event.ci !== undefined && event.ci.waiting !== true;
  return logRead && still.includes('ci-log') ? [{ ...event, kind: 'ci-log' }] : [];
}

/** Whether `pull`'s checks failing is news, and what its new mark keeps of the failures told. */
interface FailureStep {
  readonly starts: boolean;
  readonly kept: Pick<PullMark, 'logOwed' | 'told'>;
}

/**
 * Failing checks are news once per head commit and failed job: a run's jobs end one by one and a re-run turns the
 * checks pending, so their state alone would tell one failure again and again (T8209). On the head already told,
 * checks failing again are news only for a failed job not told yet (a re-run's job has a new id) or when no failed job
 * is named (a status context); another head's failure always is. Checks that never stopped failing are news again for
 * a job not told yet only while every told one still failing is a cancelled job, as such a job may say nothing of the
 * change and would hide the first real failure. Without a head read, or a head told before, they are
 * news when they start. The jobs failing at a first read, or under a mark that kept none, count as told.
 */
function failureStep(last: PullMark | undefined, pull: HostPull): FailureStep {
  const failing = pull.checks === 'failing';
  const failed = failing ? pull.failedJobs.map(({ id }) => id) : [];
  // An empty head names no commit, and a mark holding one would not read back (auto.ts parseTold).
  const head = pull.headCommit === '' ? undefined : pull.headCommit;
  const toldHere = last?.told !== undefined && last.told.head === head ? last.told.jobs : undefined;
  const starts = last !== undefined && failing && startsFailing(last, head, toldHere, pull.failedJobs);
  const countsAsTold = last === undefined || (last.checks === 'failing' && last.told === undefined);
  const jobs = [...new Set([...(toldHere ?? []), ...(starts || countsAsTold ? failed : [])])];
  return {
    starts,
    kept: {
      ...(last?.logOwed === true && toldHere !== undefined && pull.checks === 'pending' ? { logOwed: true } : {}),
      ...(head === undefined || jobs.length === 0 ? {} : { told: { head, jobs } }),
    },
  };
}

/** Whether checks failing at `head` are a failure not told yet: `toldHere` is the jobs told for that head, `failed` those failing now. */
function startsFailing(last: PullMark, head: string | undefined, toldHere: readonly number[] | undefined, failed: readonly FailedJob[]): boolean {
  if (toldHere === undefined) {
    return last.checks !== 'failing' || (head !== undefined && last.told !== undefined);
  }
  const untold = failed.some(({ id }) => !toldHere.includes(id));
  if (last.checks !== 'failing') {
    return untold || failed.length === 0;
  }
  const still = failed.filter(({ id }) => toldHere.includes(id));
  return untold && still.length > 0 && still.every(({ cancelled }) => cancelled === true);
}

/**
 * Whether a repository's marks wait for the second read a drop is told at (`landingStep`). A quiet repository gives
 * `issue watch` no change to sync for, so without this the drop would stay untold until something else happened there.
 */
export function landingCheckOwed(pulls: ReadonlyMap<string, PullWatch>): boolean {
  return [...pulls.values()].some(({ open }) => open.some(({ landing }) => landing?.gone === true));
}

/** What a pull request's way to landing gives as news, and what its new mark keeps of it. */
interface LandingStep {
  readonly news: readonly LandingEventKind[];
  readonly kept: Pick<PullMark, 'landing'>;
}

/**
 * A pull request on its way to landing that stops there says nothing on the host, so its session would wait for a
 * merge that never comes (#2206). At the head marked:
 * - off its way is `dropped`, told at the second read that finds it so: the host takes one out of its merge queue a
 *   moment before it merges it, so a read between the two would tell a landing as a drop;
 * - still on its way with its approval gone is `landing-unapproved`, as it waits for a review nobody knows of.
 * A head that moved takes it off its way, which whoever pushed knows; only auto-merge still on from the same
 * switching-on is news (`landing-moved`), as it would now land a head nobody switched it on for. Switched on again
 * since, it is not.
 */
function landingStep(last: PullMark | undefined, pull: HostPull): LandingStep {
  const was = last?.landing;
  const now = landingMark(pull);
  const kept = now === undefined ? {} : { landing: now };
  if (was === undefined) {
    return { news: [], kept };
  }
  if (was.head !== pull.headCommit) {
    return { news: now?.autoAt !== undefined && now.autoAt === was.autoAt ? ['landing-moved'] : [], kept };
  }
  if (now === undefined) {
    return was.gone === true ? { news: ['dropped'], kept } : { news: [], kept: { landing: { ...was, gone: true } } };
  }
  return { news: last?.review === 'approved' && pull.review === 'review-required' ? ['landing-unapproved'] : [], kept };
}

/**
 * The mark of a pull request on its way to landing now; undefined when it is not, or has no head to mark. Auto-merge a
 * bot switched on is no such way: a workflow's own token starts no merge queue, and nobody waits for it.
 */
function landingMark({ headCommit, landing }: HostPull): LandingMark | undefined {
  const autoAt = landing?.auto?.bot === false ? landing.auto.at : undefined;
  if (headCommit === undefined || headCommit === '' || landing === undefined || (!landing.queued && autoAt === undefined)) {
    return undefined;
  }
  return { head: headCommit, ...(landing.queued ? { queued: true } : {}), ...(autoAt === undefined ? {} : { autoAt }) };
}

/** The events a mark's change makes: each state that starts with it; `failureStarts` says whether its failing checks do. */
function changes(last: PullMark, now: PullMark, failureStarts: boolean): PullEventKind[] {
  return [
    ...(now.mergeable === 'conflicting' && last.mergeable !== 'conflicting' ? ['conflict' as const] : []),
    ...(failureStarts ? ['checks-failing' as const] : []),
    ...(now.checks === 'passing' && (last.checks === 'failing' || last.checks === 'pending') ? ['checks-passing' as const] : []),
    ...(now.review !== last.review && now.review === 'approved' ? ['approved' as const] : []),
    ...(now.review !== last.review && now.review === 'changes-requested' ? ['changes-requested' as const] : []),
  ];
}

/** Whether `time` is after `cursor`; every time is after no cursor (a repository that had no pull request yet). */
function isAfter(time: string, cursor: string | undefined): boolean {
  return cursor === undefined || Date.parse(time) > Date.parse(cursor);
}

/** The newest of `times` and `cursor`, or undefined when there is none. */
function newest(times: readonly string[], cursor: string | undefined): string | undefined {
  return [...times, ...(cursor === undefined ? [] : [cursor])].reduce<string | undefined>((best, time) => (best === undefined || Date.parse(time) > Date.parse(best) ? time : best), undefined);
}

/**
 * Who hears about `pull`: the owner of the task its branch names (`t<id>-...`, worktree/branch-task.ts), when it is a
 * branch of the repository itself by one of the team's own authors (`isOurAuthor`), else `watcher`. A fork's
 * branch name, or anyone else's, is theirs to choose, so it never routes news to a session.
 */
export function pullRecipient(pull: HostPull, ours: OurLogins, ownerOf: (task: string) => string | undefined, watcher: string): string {
  return branchOwner(pull, ours, ownerOf) ?? watcher;
}

/** The owner of the task one of our authors' own branch names (`ownBranchTask`); undefined when the pull request goes to the watcher. */
function branchOwner(pull: HostPull, ours: OurLogins, ownerOf: (task: string) => string | undefined): string | undefined {
  const task = ownBranchTask(pull, ours);
  return task === undefined ? undefined : ownerOf(task);
}

/** What `pullTasks` judges a new pull request by. */
export interface PullTaskRules {
  readonly ours: OurLogins;
  readonly ownerOf: (task: string) => string | undefined;
  readonly watcher: string;
  /** Every ref a task of the register holds: a pull request one holds gets no second task. */
  readonly held: ReadonlySet<string>;
  readonly rules: Pick<ImportRules, 'maxTitle' | 'priorities' | 'secrets'>;
  /** A contributor's pull request's answer target, in hours [replies.targetHours.pull]. */
  readonly targetHours: number;
}

/**
 * The import steps that give each new pull request going to the watcher (`pullRecipient`: a fork's, an outside
 * author's, or one on a branch naming no task with an owner) a task of the watcher's, so it sits on a list until
 * someone answers it, not only in an inbox line. Its ref is the pull request's and it is due at a contributor's pull
 * request's answer target (clock.ts) after it opened. A ref a task holds gets none, so a second read adds no twin.
 */
export function pullTasks(events: readonly PullEvent[], at: PullTaskRules): SyncStep[] {
  const steps: SyncStep[] = [];
  const taken = new Set(at.held);
  for (const { kind, pull } of events) {
    const ref = issueRef(pull.repo, pull.number);
    if (kind !== 'opened' || taken.has(ref) || branchOwner(pull, at.ours, at.ownerOf) !== undefined) {
      continue;
    }
    taken.add(ref);
    steps.push({ kind: 'add', ref, input: pullTaskInput(pull, ref, at) });
  }
  return steps;
}

/**
 * The watcher's task for `pull`. Its title is outside input, read as the issue import reads an issue's: it carries
 * the pull request's title only for an author inside the repository (trust.ts), on one plain line and only when no
 * secret shape is in it; else it names the pull request and its author. Its description is written here, from the
 * host's fields, as the pull request read carries no body.
 */
function pullTaskInput(pull: HostPull, ref: string, at: PullTaskRules): ImportInput {
  const opened = Date.parse(pull.createdAt);
  const due = formatUtcMinute(new Date(opened + at.targetHours * MS_PER_HOUR));
  const by = pull.author === '' ? 'a deleted account' : pull.author;
  const inside = isInsideAuthor(pull.authorAssociation);
  const title = plainLine(storedText(pull.title));
  const shown = inside && title !== '' && at.rules.secrets.find(title) === undefined ? `Pull request: ${title}` : `Pull request ${pull.repo}#${pull.number} by ${by}`;
  const where = [...(isOurAuthor(pull.authorAssociation, pull.author, at.ours) ? [] : ['outside']), ...(pull.fork ? ['fork'] : [])];
  const description = [
    `Pull request ${pull.url} opened by ${by}${where.length > 0 ? ` (${where.join(', ')})` : ''} at ${formatUtcMinute(new Date(opened))} UTC:`,
    `answer it on GitHub by ${due} UTC, its ${at.targetHours} h target.${inside ? '' : ' Its title stays on GitHub: its author is outside the repository.'}`,
  ].join(' ');
  // An outside person's pull request is never held for budget (T7170): the task is written exempted, and so is the
  // work holding its ref or planned before it (register/waited-on.ts budgetExemptTasks).
  const exempt = isOutsidePerson(pull, at.ours) ? { exempt: true as const } : {};
  return { title: cutTitle(shown, at.rules.maxTitle), description, owner: at.watcher, ref, priority: issuePriority([], at.rules.priorities), due, ...exempt };
}

/** One session that hears about a pull request, and whether it only follows it (its copy never wakes). */
export interface PullListener {
  readonly to: string;
  readonly followed: boolean;
}

/**
 * Everyone who hears about a pull request: its `recipient` (`pullRecipient`), then the `holder`, the owner of a task
 * whose ref links it, and its `followers` (follows.ts), those two as followers: the pull request's needs are its
 * recipient's to wake for. A session is listed once, as the first it is.
 */
export function pullListeners(recipient: string, linked: readonly string[], followers: readonly string[]): PullListener[] {
  const listeners: PullListener[] = [{ to: recipient, followed: false }];
  for (const to of [...linked, ...followers]) {
    if (!listeners.some((listener) => listener.to === to)) {
      listeners.push({ to, followed: true });
    }
  }
  return listeners;
}

/** The task one of our authors' own branch of the repository names (`t<id>-...`); undefined for a fork, anyone else or another branch name. */
export function ownBranchTask(pull: HostPull, ours: OurLogins): string | undefined {
  return pull.fork || !isOurAuthor(pull.authorAssociation, pull.author, ours) ? undefined : branchTaskIn(pull.head);
}

/** The events of each listener, in the order first seen (`pullListeners`); a follower gets its own copy, marked `followed`. */
export function eventsByRecipient(events: readonly PullEvent[], listenersOf: (pull: HostPull) => readonly PullListener[]): Map<string, PullEvent[]> {
  const byRecipient = new Map<string, PullEvent[]>();
  for (const event of events) {
    for (const { to, followed } of listenersOf(event.pull)) {
      byRecipient.set(to, [...(byRecipient.get(to) ?? []), followed ? { ...event, followed: true } : event]);
    }
  }
  return byRecipient;
}

/** The pull requests one inbox line names; the rest are counted. */
const NAMED_PULLS = 8;
/** How much of a pull request title an inbox line repeats. */
const TITLE_CHARS = 60;
/** How much of a CI job or step name an inbox line repeats. */
const JOB_CHARS = 40;

/** How each event reads in a line. */
const EVENT_WORDS: Readonly<Record<PullEventKind, string>> = {
  opened: 'opened',
  merged: 'merged',
  closed: 'closed unmerged',
  conflict: 'conflicts with its base',
  'checks-failing': 'checks failing',
  'ci-log': 'log of its failing checks is out',
  'checks-passing': 'checks passing',
  approved: 'approved',
  'changes-requested': 'changes requested',
  dropped: 'dropped on its way to landing',
  'landing-moved': 'its head moved with auto-merge still on',
  'landing-unapproved': 'lost its approval on its way to landing',
};

/** One session's inbox line, and whether it wakes the session. */
export interface PullNews {
  readonly text: string;
  readonly wake: boolean;
}

/**
 * The inbox line for `events`, one entry per pull request in the order first seen, at most NAMED_PULLS named and
 * the rest counted. A title is outside input: quoted, as data, and cut short. Failing checks with an excerpt name
 * each failed job and step, quoted and cut the same way, and the file holding its log's end. It wakes the session only for what
 * needs its hand now (T3021 section 3): a conflict, failing checks, their log once it is out, changes requested or a landing that stopped
 * (`landingStep`) on a session's own pull request (one of our authors' branch that names a task, `ownBranchTask`). The rest (a merge, a close, an approval,
 * checks passing, an outsider's conflict or red checks, which are the outsider's to fix, anything a follower hears,
 * and an outsider's new pull request, which is intake work for the watcher, githubWatcher, answered by its target, not
 * at once; waking the lead for each cost a full turn of its context) waits for the session's next turn. Anyone not
 * one of `ours` counts as an outsider, a collaborator too. Checks failing only for jobs no step of which ran
 * (`PullEvent.untaken`) wake no one either: the change has nothing to fix.
 */
export function pullNewsText(events: readonly PullEvent[], ours: OurLogins): PullNews {
  const byPull = new Map<string, { pull: HostPull; events: PullEvent[] }>();
  for (const event of events) {
    const key = issueRef(event.pull.repo, event.pull.number);
    const entry = byPull.get(key) ?? { pull: event.pull, events: [] };
    entry.events.push(event);
    byPull.set(key, entry);
  }
  const entries = [...byPull].map(([ref, { pull, events: own }]) => `${ref} ${JSON.stringify(cut(shownLine(pull.title), TITLE_CHARS))}: ${own.map((event) => eventWords(event, ours)).join(', ')}`);
  const more = entries.length - NAMED_PULLS;
  return {
    text: `GitHub pull requests: ${entries.slice(0, NAMED_PULLS).join('; ')}${more > 0 ? `; and ${more} more` : ''}`,
    wake: events.some(({ kind, pull, untaken, followed }) => followed !== true && untaken === undefined && wakes(kind, pull, ours)),
  };
}

/** Whether `kind` on `pull` wakes its recipient (pullNewsText). */
function wakes(kind: PullEventKind, pull: HostPull, ours: OurLogins): boolean {
  switch (kind) {
    case 'conflict':
    case 'checks-failing':
    case 'ci-log':
    case 'changes-requested':
    case 'dropped':
    case 'landing-moved':
    case 'landing-unapproved':
      return ownBranchTask(pull, ours) !== undefined;
    case 'opened':
    case 'merged':
    case 'closed':
    case 'checks-passing':
    case 'approved':
      return false;
  }
}

/**
 * The way out of a conflict, said with the news (T2693). One of the team's own pull requests is rebased onto the
 * newest base and pushed back to its own branch with a lease, so it stays one branch and one pull request. An outsider's
 * is theirs to rebase, so the watcher names its files (`teamrig pr conflicts`) in a comment, or takes the change over.
 */
function conflictFix(pull: HostPull, ours: OurLogins): string {
  return isOurAuthor(pull.authorAssociation, pull.author, ours)
    ? 'rebase it onto the newest base and push it back to the same branch with --force-with-lease'
    : `teamrig pr conflicts ${pull.repo}#${pull.number} names its files: comment the rebase it needs, or take it over`;
}

/** The way back to landing, said with each landing event; empty for any other kind. */
function landingFix(kind: PullEventKind, pull: HostPull): string {
  const merge = `teamrig pr merge ${pull.repo}#${pull.number}`;
  switch (kind) {
    case 'dropped':
      return `still open at the same head, out of the merge queue or its auto-merge off: read why, fix it, then ${merge} again`;
    case 'landing-moved':
      return `it would land a head nobody switched it on for: switch it off, have the new head approved, then ${merge}`;
    case 'landing-unapproved':
      return `it waits for a review: have its head approved again, then ${merge} if it is not on its way`;
    default:
      return '';
  }
}

/** Failing checks that say nothing of the change: the jobs no step of which ran, and the summary job red because of them. */
function untakenWords(untaken: readonly OutsideText[], pull: HostPull): string {
  const quoted = (names: readonly OutsideText[]): string => names.map((name) => JSON.stringify(cut(shownLine(name), JOB_CHARS))).join(', ');
  const summary = pull.failedJobs.filter(({ cancelled }) => cancelled !== true).map(({ name }) => name);
  const beside = summary.length === 0 ? '' : `, and ${quoted(summary)}, which started after every other check had ended`;
  return `checks failing only for ${quoted(untaken)}, cancelled before any step ran${beside}: nothing of the change failed; teamrig ci rerun starts it again`;
}

function eventWords({ kind, pull, ci, untaken }: PullEvent, ours: OurLogins): string {
  if (untaken !== undefined) {
    return untakenWords(untaken, pull);
  }
  if ((kind === 'checks-failing' || kind === 'ci-log') && ci !== undefined) {
    const jobs = ci.jobs.map(({ name, step }) => `${JSON.stringify(cut(shownLine(name), JOB_CHARS))}${step === undefined ? '' : ` at ${JSON.stringify(cut(shownLine(step), JOB_CHARS))}`}`);
    return `${EVENT_WORDS[kind]} (${jobs.join(', ')}; ${ci.waiting === true ? `not every log could be read yet: a line follows once they are; those read are in ${ci.file}` : `log end in ${ci.file}`})`;
  }
  if (kind === 'conflict') {
    return `${EVENT_WORDS[kind]} (${conflictFix(pull, ours)})`;
  }
  if (kind !== 'opened') {
    const fix = landingFix(kind, pull);
    return fix === '' ? EVENT_WORDS[kind] : `${EVENT_WORDS[kind]} (${fix})`;
  }
  const by = pull.author === '' ? 'a deleted account' : pull.author;
  const where = [...(isOurAuthor(pull.authorAssociation, pull.author, ours) ? [] : ['outside']), ...(pull.fork ? ['fork'] : []), ...(pull.draft ? ['draft'] : [])];
  return `opened by ${by}${where.length > 0 ? ` (${where.join(', ')})` : ''}`;
}
