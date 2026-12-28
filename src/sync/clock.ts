/**
 * The response clock on a tracker's threads (T3021 section 4, slice E; tracker-neutral since T5796): how long an outsider has waited for an answer of
 * ours in words, against the team's target per kind of thread [replies.targetHours]. Code keeps it at 0 tokens: at
 * REMIND_SHARE of the target the session answering it gets one unwoken inbox line, at the target the thread's owner an
 * unwoken GH-LATE line, and `teamrig check` raises GH-LATE for the lead a second window later (leadTurnAt), or at the
 * target when the owner is told nothing. Pure: the sync reads the threads and keeps the clocks in their own state file
 * (src/cli/commands/issue-clock.ts, src/cli/replies-state.ts). The targets are read at each step, not kept on a clock, so a changed target
 * moves the clocks already running.
 */

import type { RepliesConfig } from '../config/types.ts';
import { isRecord } from '../core/guards.ts';
import { parseObject, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';
import type { TimeZone } from '../core/zone.ts';
import type { PostMark } from '../issues/host.ts';
import type { HostIssue, IssueComment } from '../issues/issue.ts';
import type { HostPull } from '../issues/pull.ts';
import { storedText } from '../outside-text/gateway.ts';

/** The kinds of thread, each with its own answer target. */
export const THREAD_KINDS = ['security', 'bug', 'pull', 'comment', 'feature'] as const;

export type ThreadKind = (typeof THREAD_KINDS)[number];

const HOUR_MS = 3_600_000;

/** The share of its target a thread waits before its owner is reminded, once. */
export const REMIND_SHARE = 0.75;

/** One post on a thread, its opening post too: when, who, and whether we wrote it. A bot's post is none: it neither starts nor stops a clock. */
export interface ThreadPost {
  readonly at: number;
  readonly ours: boolean;
  /** Its author's login on the tracker. */
  readonly login: string;
}

/** An open thread as one read saw it. */
export interface Thread {
  /** The connector that read it, such as `github`. */
  readonly tracker: string;
  /** `owner/name`. */
  readonly repo: string;
  /** As the task list names it (sync/map.ts issueRef). */
  readonly ref: string;
  readonly kind: ThreadKind;
  /** The session that answers it. */
  readonly owner: string;
  /** As the tracker has it, outside input. */
  readonly title: string;
  readonly posts: readonly ThreadPost[];
}

/** A running clock: the thread has waited since `since` for an answer of ours. */
export interface Clock {
  readonly tracker: string;
  readonly repo: string;
  readonly ref: string;
  readonly kind: ThreadKind;
  readonly owner: string;
  readonly title: string;
  /** The login of the post the wait started at. */
  readonly author: string;
  /** Whether that author was an active contributor at the last step (sync/contributors.ts): their wait runs on the faster clock. */
  readonly contributor: boolean;
  /**
   * The session a lead assigned this wait to by hand (`teamrig replies assign`), empty for none: it answers in place of
   * `owner` until this wait ends, so a new wait after our answer goes back to the routing.
   */
  readonly assignedTo: string;
  readonly since: number;
  /** When its owner was reminded; undefined until then. */
  readonly remindedAt: number | undefined;
  /** When its owner was told GH-LATE at the target; undefined until then, and always for an owner not told first. */
  readonly toldAt: number | undefined;
  /** Whether it is the lead's at its target with its owner told nothing: a wait already past it when an older format was read. */
  readonly leadAtTarget: boolean;
}

/**
 * When the thread started waiting on us: its oldest outside post after our newest one, or undefined when we spoke
 * last or no outsider posted. The oldest, not the newest: a "any news?" follow-up must not restart the wait.
 */
export function waitingSince(posts: readonly ThreadPost[]): number | undefined {
  return waitingPost(posts)?.at;
}

/** The post waitingSince starts at, so its author is named too. */
function waitingPost(posts: readonly ThreadPost[]): ThreadPost | undefined {
  const ordered = [...posts].sort((a, b) => a.at - b.at);
  const lastOurs = ordered.findLastIndex((post) => post.ours);
  return ordered.slice(lastOurs + 1).find((post) => !post.ours);
}

/** The session that answers a clock's wait: the one a lead assigned it to, else the routed owner. */
export function answererOf(clock: Pick<Clock, 'owner' | 'assignedTo'>): string {
  return clock.assignedTo === '' ? clock.owner : clock.assignedTo;
}

/** What the clocks are timed against: the team's [replies] block, read at each step. */
export type ReplyTargets = Pick<RepliesConfig, 'targetHours' | 'activeTargetHours'>;

/** The fields of a clock its target hangs on. */
export type TimedClock = Pick<Clock, 'kind' | 'contributor'>;

/**
 * A clock's target in hours: its kind's, or for an active contributor the shorter of that and
 * [replies.activeTargetHours], so a security report keeps its 4 h and an active target at or past a kind's leaves it.
 */
export function targetHoursOf(clock: TimedClock, targets: ReplyTargets): number {
  const kind = targets.targetHours[clock.kind];
  return clock.contributor ? Math.min(kind, targets.activeTargetHours) : kind;
}

/** Whether a clock's reminder wakes its answerer: only when the active contributor clock made its target shorter. */
export function remindWakes(clock: TimedClock, targets: ReplyTargets): boolean {
  return clock.contributor && targets.activeTargetHours < targets.targetHours[clock.kind];
}

/** A clock's kind as its lines name it, with the active contributor said only when their faster clock times it. */
function kindWords(clock: TimedClock, targets: ReplyTargets): string {
  return remindWakes(clock, targets) ? `${clock.kind}, active contributor` : clock.kind;
}

/** A clock's target in milliseconds. */
export function targetMs(clock: TimedClock, targets: ReplyTargets): number {
  return targetHoursOf(clock, targets) * HOUR_MS;
}

/** Whether a clock passed its target at `now`. */
export function isLate(clock: TimedClock & Pick<Clock, 'since'>, now: number, targets: ReplyTargets): boolean {
  return now - clock.since >= targetMs(clock, targets);
}

/**
 * Whether a thread's owner is told GH-LATE at the target before the lead is (#1507): a session of the team other
 * than the lead. The lead's own threads, and those of an owner off the team, go to the lead at the target.
 */
export type OwnerFirst = (owner: string) => boolean;

export function ownerFirstOf(sessions: readonly string[], lead: string): OwnerFirst {
  const first = new Set(sessions.filter((id) => id !== lead));
  return (owner) => first.has(owner);
}

/**
 * The session a clock tells GH-LATE before the lead, undefined when the lead is told at the target: the session the
 * wait is assigned to (`assignedTo`) when it is one told first, as it answers in place of the routed owner, else the
 * routed owner when it is one. So an assignment to the lead or off the team leaves the routed owner told first.
 */
export function firstToldOf(clock: Pick<Clock, 'owner' | 'assignedTo'>, ownerFirst: OwnerFirst): string | undefined {
  if (clock.assignedTo !== '' && ownerFirst(clock.assignedTo)) {
    return clock.assignedTo;
  }
  return ownerFirst(clock.owner) ? clock.owner : undefined;
}

/** The longest the lead waits after a thread's owner was told GH-LATE; shorter targets wait their own length. */
export const LEAD_WINDOW_MAX_HOURS = 24;

/**
 * When `teamrig check` shows the lead GH-LATE: at the target for a clock with no session told first (firstToldOf) or
 * one the lead had already (`leadAtTarget`), else a second window after that session was told (from the target while
 * not told yet), as long as the target and at most LEAD_WINDOW_MAX_HOURS: with the default targets a security report
 * 8 h in all, a bug 48 h, a feature ask 96 h.
 */
export function leadTurnAt(
  clock: TimedClock & Pick<Clock, 'owner' | 'assignedTo' | 'since' | 'toldAt' | 'leadAtTarget'>,
  targets: ReplyTargets,
  ownerFirst: OwnerFirst,
): number {
  const target = dueAt(clock, targets);
  if (clock.leadAtTarget || firstToldOf(clock, ownerFirst) === undefined) {
    return target;
  }
  return (clock.toldAt ?? target) + Math.min(targetMs(clock, targets), LEAD_WINDOW_MAX_HOURS * HOUR_MS);
}

/** What one sync's read does to the clocks: the clocks kept, those whose owner is reminded now, and those whose owner is told GH-LATE now. */
export interface ClockStep {
  readonly clocks: ReadonlyMap<string, Clock>;
  readonly remind: readonly Clock[];
  readonly tell: readonly Clock[];
}

/** `clock` with the lead's turn at its target dropped while that target is still ahead at `now`: an older format's wait not late yet, whose owner is told first. */
function withTurnCome(clock: Clock, now: number, targets: ReplyTargets): Clock {
  return clock.leadAtTarget && !isLate(clock, now, targets) ? { ...clock, leadAtTarget: false } : clock;
}

/**
 * The clocks after a read of the repositories in `read`: each open thread waiting on us keeps its clock (and whether
 * its sessions were reminded and told) while the wait it times and the sessions it reminds and tells are the same,
 * else starts a fresh one; a thread answered, closed or gone stops its clock. A new owner who takes a thread over gets
 * a fresh window on purpose, even once the lead's turn had come: the new owner gets its chance before the lead is
 * asked again. A repository not read this time (it failed) keeps its clocks as they were. A clock the lead has already
 * (`leadAtTarget`) tells its owner nothing more. A clock past its target with a session told first (firstToldOf) not
 * told yet tells it now, once, with no reminder; else a clock past REMIND_SHARE of its target that was never
 * reminded is reminded now, once. Whom it is assigned to is kept while the same wait runs, and cleared with a fresh
 * one. Whether its author is an active contributor (`isContributor`) is read at each step, so an author who becomes
 * one mid-wait moves the target.
 */
export function stepClocks(
  before: ReadonlyMap<string, Clock>,
  read: ReadonlySet<string>,
  threads: readonly Thread[],
  now: number,
  targets: ReplyTargets,
  ownerFirst: OwnerFirst,
  isContributor: (login: string) => boolean = () => false,
): ClockStep {
  const held = new Map([...before].map(([ref, clock]) => [ref, withTurnCome(clock, now, targets)]));
  const clocks = new Map([...held].filter(([, clock]) => !read.has(clock.repo)));
  const remind: Clock[] = [];
  const tell: Clock[] = [];
  for (const thread of threads) {
    const waiting = waitingPost(thread.posts);
    if (waiting === undefined) {
      continue;
    }
    const since = waiting.at;
    const last = held.get(thread.ref);
    const same = last?.since === since ? last : undefined;
    // A reminder went to the answerer then and GH-LATE to the session told first: one who takes the thread over
    // mid-wait was told nothing yet. An assignment kept over a new routed owner keeps them both, so nothing is told twice.
    const next = { owner: thread.owner, assignedTo: same?.assignedTo ?? '' };
    const kept = same !== undefined && answererOf(same) === answererOf(next) && firstToldOf(same, ownerFirst) === firstToldOf(next, ownerFirst) ? same : undefined;
    const { tracker, repo, ref, kind, owner, title } = thread;
    let clock: Clock = {
      tracker,
      repo,
      ref,
      kind,
      owner,
      title,
      author: waiting.login,
      contributor: isContributor(waiting.login),
      assignedTo: next.assignedTo,
      since,
      remindedAt: kept?.remindedAt,
      toldAt: kept?.toldAt,
      leadAtTarget: kept?.leadAtTarget ?? false,
    };
    if (clock.leadAtTarget) {
      clocks.set(thread.ref, clock);
      continue;
    }
    if (clock.toldAt === undefined && firstToldOf(clock, ownerFirst) !== undefined && isLate(clock, now, targets)) {
      clock = { ...clock, remindedAt: clock.remindedAt ?? now, toldAt: now };
      tell.push(clock);
    } else if (clock.remindedAt === undefined && now - since >= targetMs(clock, targets) * REMIND_SHARE) {
      clock = { ...clock, remindedAt: now };
      remind.push(clock);
    }
    clocks.set(thread.ref, clock);
  }
  return { clocks, remind, tell };
}

/** What a post is to the clock, as the tracker that read it marks it (issues/host.ts PostMarks), the team's logins bound. */
export type MarkPost = (post: IssueComment) => PostMark;

/**
 * An open issue as a thread: its opening post and its comments read, each as `mark` has it, one marked none left
 * out; `owner` answers it. Its kind by label (`security`, then `bug`, matched without case), else a comment on a
 * thread we hold (`held`: a task of ours tracks it), else a feature ask or question. Undefined for a closed one.
 */
export function issueThread(tracker: string, issue: HostIssue, ref: string, owner: string, held: boolean, mark: MarkPost): Thread | undefined {
  if (issue.state !== 'open') {
    return undefined;
  }
  const opening = issue.createdAt === undefined ? [] : [{ at: issue.createdAt, login: issue.author, authorAssociation: issue.authorAssociation, authorKind: issue.authorKind }];
  return { tracker, repo: issue.repo, ref, kind: issueKind(issue.labels, held), owner, title: storedText(issue.title), posts: threadPosts([...opening, ...issue.comments], mark) };
}

/**
 * An open pull request as a `pull` thread: its opening and its comments and reviews read, each as `mark` has it, as
 * on an issue; `owner` answers it. Undefined for a merged or closed one, and for a draft: it asks nobody to look
 * yet, so its wait starts once it is marked ready.
 */
export function pullThread(tracker: string, pull: HostPull, ref: string, owner: string, mark: MarkPost): Thread | undefined {
  if (pull.state !== 'open' || pull.draft) {
    return undefined;
  }
  const opening = { at: pull.createdAt, login: pull.author, authorAssociation: pull.authorAssociation, authorKind: pull.authorKind };
  return { tracker, repo: pull.repo, ref, kind: 'pull', owner, title: storedText(pull.title), posts: threadPosts([opening, ...pull.posts], mark) };
}

/** A thread's posts as `mark` has them, one marked none (it neither starts nor stops a clock) left out. */
function threadPosts(posts: readonly IssueComment[], mark: MarkPost): ThreadPost[] {
  return posts.flatMap((post) => {
    const marked = mark(post);
    return marked === 'none' ? [] : [{ at: Date.parse(post.at), ours: marked === 'ours', login: post.login }];
  });
}

function issueKind(labels: readonly string[], held: boolean): ThreadKind {
  const has = (name: string): boolean => labels.some((label) => label.toLowerCase() === name);
  if (has('security')) {
    return 'security';
  }
  if (has('bug')) {
    return 'bug';
  }
  return held ? 'comment' : 'feature';
}

/**
 * The format of the replies file this code writes: 3, each row adding when its owner was told GH-LATE (`toldAt`) and
 * whether the lead has it at its target (`leadAtTarget`, #1507). Format 2 named each row's tracker, title, waiting
 * author and assignee; format 1 was GitHub's clocks file, its rows read as GitHub's with those left empty.
 * Both still read, each clock as the lead's at its target, as it was then; the first sync keeps that turn only for a
 * wait already past it (stepClocks), so an upgrade keeps every running clock. A file in a newer format, or damaged,
 * reads as no clock running; a write refuses a newer one (src/cli/commands/issue-clock.ts).
 */
export const CLOCK_STATE_FORMAT = 3;

/** The only tracker format 1 ever kept clocks for. */
const FORMAT_1_TRACKER = 'github';

/** The clocks a file holds by ref; a damaged entry is left out, a damaged file reads as none. */
export function parseClocks(text: string): Map<string, Clock> {
  return readClocks(text).clocks;
}

/**
 * A replies file's read, with what it left out: `unreadable` for a file that is damaged or in a format no teamrig
 * wrote, `newer` for one a newer teamrig wrote, each read as no clock; `leftOut` counts the damaged rows of a file
 * otherwise read.
 */
export interface ClocksRead {
  readonly clocks: Map<string, Clock>;
  readonly state: 'read' | 'unreadable' | 'newer';
  readonly leftOut: number;
}

export function readClocks(text: string): ClocksRead {
  const record = parseObject(text.trim());
  const format = record?.[VERSION_FIELD];
  const list = format === 1 || format === 2 || format === CLOCK_STATE_FORMAT ? record?.['clocks'] : undefined;
  if (!Array.isArray(list)) {
    const newer = typeof format === 'number' && format > CLOCK_STATE_FORMAT;
    return { clocks: new Map(), state: newer ? 'newer' : 'unreadable', leftOut: 0 };
  }
  const clocks = list.flatMap((value) => clockOf(value, format));
  return { clocks: new Map(clocks.map((clock) => [clock.ref, clock])), state: 'read', leftOut: list.length - clocks.length };
}

function clockOf(value: unknown, format: unknown): Clock[] {
  if (!isRecord(value)) {
    return [];
  }
  const formatOne = format === 1;
  const { repo, ref, kind, owner, since, remindedAt, contributor, toldAt, leadAtTarget } = value;
  const time = (at: unknown): at is number => typeof at === 'number' && Number.isFinite(at);
  if (typeof repo !== 'string' || typeof ref !== 'string' || typeof owner !== 'string' || !isThreadKind(kind) || !time(since)) {
    return [];
  }
  const text = (field: string): string | undefined => {
    const found = value[field];
    return typeof found === 'string' ? found : undefined;
  };
  const tracker = formatOne ? FORMAT_1_TRACKER : text('tracker');
  const title = formatOne ? '' : text('title');
  const author = formatOne ? '' : text('author');
  const assignedTo = formatOne ? '' : text('assignedTo');
  if (tracker === undefined || title === undefined || author === undefined || assignedTo === undefined) {
    return [];
  }
  const older = format !== CLOCK_STATE_FORMAT;
  // An older teamrig wrote no contributor field: its clocks run on their kind's target until the next step reads it.
  return [
    {
      tracker,
      repo,
      ref,
      kind,
      owner,
      title,
      author,
      contributor: contributor === true,
      assignedTo,
      since,
      remindedAt: time(remindedAt) ? remindedAt : undefined,
      toldAt: !older && time(toldAt) ? toldAt : undefined,
      leadAtTarget: older || leadAtTarget === true,
    },
  ];
}

function isThreadKind(value: unknown): value is ThreadKind {
  return THREAD_KINDS.some((kind) => kind === value);
}

export function formatClocks(clocks: ReadonlyMap<string, Clock>): string {
  return toJsonlLine({
    [VERSION_FIELD]: CLOCK_STATE_FORMAT,
    clocks: [...clocks.values()].map(({ tracker, repo, ref, kind, owner, title, author, contributor, assignedTo, since, remindedAt, toldAt, leadAtTarget }) => ({
      tracker,
      repo,
      ref,
      kind,
      owner,
      title,
      author,
      contributor,
      assignedTo,
      since,
      ...(remindedAt === undefined ? {} : { remindedAt }),
      ...(toldAt === undefined ? {} : { toldAt }),
      ...(leadAtTarget ? { leadAtTarget } : {}),
    })),
  });
}

/** How long a clock has run, in whole hours. */
export function waitedHours(clock: Pick<Clock, 'since'>, now: number): number {
  return Math.floor((now - clock.since) / HOUR_MS);
}

/** The ask an owner's line ends with: answer `what` (one thread, or each of several) in words on the thread by `by`. */
function answerBy(what: 'it' | 'each', by: string): string {
  return `answer ${what} in words in its thread by ${by}`;
}

/** The answerer's unwoken reminder at REMIND_SHARE of the target. */
export function reminderText(clock: Clock, now: number, zone: TimeZone, targets: ReplyTargets, ownerFirst: OwnerFirst): string {
  const due = new Date(dueAt(clock, targets));
  const first = firstToldOf(clock, ownerFirst);
  const told = first === answererOf(clock) ? 'you' : first;
  const after = told === undefined ? 'GH-LATE goes to the lead' : `GH-LATE goes to ${told}, and to the lead from ${zone.shortMinute(new Date(leadTurnAt(clock, targets, ownerFirst)))}`;
  return (
    `${clock.ref} (${kindWords(clock, targets)}) has waited ${waitedHours(clock, now)} h for an answer of ours, since ${zone.shortMinute(new Date(clock.since))}; ` +
    `${answerBy('it', zone.shortMinute(due))}, its ${targetHoursOf(clock, targets)} h target, or ${after}`
  );
}

/** The owner's unwoken GH-LATE line at the target, saying by when the lead is told. */
export function toldText(clock: Clock, now: number, zone: TimeZone, targets: ReplyTargets, ownerFirst: OwnerFirst): string {
  return (
    `GH-LATE ${clock.ref} (${kindWords(clock, targets)}) has waited ${waitedHours(clock, now)} h for an answer of ours since ${zone.shortMinute(new Date(clock.since))}, ` +
    `past its ${targetHoursOf(clock, targets)} h target: ${answerBy('it', zone.shortMinute(new Date(leadTurnAt(clock, targets, ownerFirst))))}, or it goes to the lead`
  );
}

/** The lead's GH-LATE line for a clock at the lead's turn, saying when the session told first was told, if it was. */
export function lateText(clock: Clock, now: number, zone: TimeZone, targets: ReplyTargets, ownerFirst: OwnerFirst): string {
  const told = clock.toldAt === undefined ? '' : `; ${firstToldOf(clock, ownerFirst) ?? clock.owner} was told at ${zone.shortMinute(new Date(clock.toldAt))}`;
  return (
    `GH-LATE ${clock.ref} (${kindWords(clock, targets)}, ${answererOf(clock)}) has waited ${waitedHours(clock, now)} h for an answer of ours since ` +
    `${zone.shortMinute(new Date(clock.since))}, past its ${targetHoursOf(clock, targets)} h target${told}: have ${answererOf(clock)} answer it in its thread`
  );
}

/** How many refs a grouped line names before it gives the rest as a count (#1475). */
const GROUPED_REFS = 3;

/** When a clock's answer target falls. */
export function dueAt(clock: TimedClock & Pick<Clock, 'since'>, targets: ReplyTargets): number {
  return clock.since + targetMs(clock, targets);
}

/** The first GROUPED_REFS of `clocks` as `named` words them, and ` and N more` for the rest. */
export function namedRefs(clocks: readonly Clock[], named: (clock: Clock) => string): string {
  const more = clocks.length - GROUPED_REFS;
  return `${clocks.slice(0, GROUPED_REFS).map(named).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/**
 * One owner's reminders of one sync as one unwoken line (#1475): a thread alone as `reminderText` words it, several
 * as their count and the first few by when each falls due, so many open threads never flood the owner's inbox.
 */
export function remindersText(clocks: readonly Clock[], now: number, zone: TimeZone, targets: ReplyTargets, ownerFirst: OwnerFirst): string {
  const [only] = clocks;
  if (only !== undefined && clocks.length === 1) {
    return reminderText(only, now, zone, targets, ownerFirst);
  }
  const byDue = [...clocks].sort((a, b) => dueAt(a, targets) - dueAt(b, targets));
  // One line goes to one answerer: "you" only when it is the session each of its threads tells first.
  const toYou = clocks.every((clock) => firstToldOf(clock, ownerFirst) === answererOf(clock));
  const after = toYou ? 'GH-LATE goes to you, and to the lead a second window later' : 'GH-LATE goes to the lead';
  return (
    `${clocks.length} threads wait for an answer of ours: ${namedRefs(byDue, (clock) => `${clock.ref} (${kindWords(clock, targets)}, by ${zone.shortMinute(new Date(dueAt(clock, targets)))})`)}; ` +
    `${answerBy('each', 'its target')}, or ${after}`
  );
}

/**
 * One owner's GH-LATE lines of one sync as one unwoken line, as `remindersText` groups reminders (#1475): a thread
 * alone as `toldText` words it, several as their count and the first few by when each goes to the lead.
 */
export function toldsText(clocks: readonly Clock[], now: number, zone: TimeZone, targets: ReplyTargets, ownerFirst: OwnerFirst): string {
  const [only] = clocks;
  if (only !== undefined && clocks.length === 1) {
    return toldText(only, now, zone, targets, ownerFirst);
  }
  const turn = (clock: Clock): number => leadTurnAt(clock, targets, ownerFirst);
  const byTurn = [...clocks].sort((a, b) => turn(a) - turn(b));
  return (
    `GH-LATE ${clocks.length} threads waited past their answer target for an answer of ours: ` +
    `${namedRefs(byTurn, (clock) => `${clock.ref} (${kindWords(clock, targets)}, by ${zone.shortMinute(new Date(turn(clock)))})`)}; ${answerBy('each', 'then')}, or it goes to the lead`
  );
}

/** The lead's one GH-LATE line for every late clock (#1475): one as `lateText` words it, several as their count and the oldest few. */
export function lateGroupText(clocks: readonly Clock[], now: number, zone: TimeZone, targets: ReplyTargets, ownerFirst: OwnerFirst): string {
  const [only] = clocks;
  if (only !== undefined && clocks.length === 1) {
    return lateText(only, now, zone, targets, ownerFirst);
  }
  const oldest = [...clocks].sort((a, b) => a.since - b.since);
  return (
    `GH-LATE ${clocks.length} threads waited past their answer target for an answer of ours, oldest first: ` +
    `${namedRefs(oldest, (clock) => `${clock.ref} (${kindWords(clock, targets)}, ${answererOf(clock)}, ${waitedHours(clock, now)} h)`)}: have their owners answer them in their threads`
  );
}

/**
 * The late clock that came to the lead last, by `turnAt` (the lead's turn, leadTurnAt, #1507): a grouped GH-LATE is
 * told again only when a newer wait goes late (#1475).
 */
export function newestLate(clocks: readonly Clock[], turnAt: (clock: Clock) => number): Clock | undefined {
  return clocks.reduce<Clock | undefined>((newest, clock) => (newest === undefined || turnAt(clock) > turnAt(newest) ? clock : newest), undefined);
}
