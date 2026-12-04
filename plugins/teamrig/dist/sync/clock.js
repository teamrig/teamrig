/**
 * The response clock on a tracker's threads (T3021 section 4, slice E; tracker-neutral since T5796): how long an outsider has waited for an answer of
 * ours in words, against the team's target per kind of thread [replies.targetHours]. Code keeps it at 0 tokens: at
 * REMIND_SHARE of the target the session answering it gets one unwoken inbox line, at the target `teamrig check` raises
 * GH-LATE for the lead. Pure: the sync reads the threads and keeps the clocks in their own state file
 * (src/cli/commands/issue-clock.ts, src/cli/replies-state.ts). The targets are read at each step, not kept on a clock, so a changed target
 * moves the clocks already running.
 */
import { isRecord } from "../core/guards.js";
import { parseObject, toJsonlLine, VERSION_FIELD } from "../core/jsonl.js";
/** The kinds of thread, each with its own answer target. */
export const THREAD_KINDS = ['security', 'bug', 'pull', 'comment', 'feature'];
const HOUR_MS = 3_600_000;
/** The share of its target a thread waits before its owner is reminded, once. */
export const REMIND_SHARE = 0.75;
/**
 * When the thread started waiting on us: its oldest outside post after our newest one, or undefined when we spoke
 * last or no outsider posted. The oldest, not the newest: a "any news?" follow-up must not restart the wait.
 */
export function waitingSince(posts) {
    return waitingPost(posts)?.at;
}
/** The post waitingSince starts at, so its author is named too. */
function waitingPost(posts) {
    const ordered = [...posts].sort((a, b) => a.at - b.at);
    const lastOurs = ordered.findLastIndex((post) => post.ours);
    return ordered.slice(lastOurs + 1).find((post) => !post.ours);
}
/** The session that answers a clock's wait: the one a lead assigned it to, else the routed owner. */
export function answererOf(clock) {
    return clock.assignedTo === '' ? clock.owner : clock.assignedTo;
}
/**
 * A clock's target in hours: its kind's, or for an active contributor the shorter of that and
 * [replies.activeTargetHours], so a security report keeps its 4 h and an active target at or past a kind's leaves it.
 */
export function targetHoursOf(clock, targets) {
    const kind = targets.targetHours[clock.kind];
    return clock.contributor ? Math.min(kind, targets.activeTargetHours) : kind;
}
/** Whether a clock's reminder wakes its answerer: only when the active contributor clock made its target shorter. */
export function remindWakes(clock, targets) {
    return clock.contributor && targets.activeTargetHours < targets.targetHours[clock.kind];
}
/** A clock's kind as its lines name it, with the active contributor said only when their faster clock times it. */
function kindWords(clock, targets) {
    return remindWakes(clock, targets) ? `${clock.kind}, active contributor` : clock.kind;
}
/** A clock's target in milliseconds. */
export function targetMs(clock, targets) {
    return targetHoursOf(clock, targets) * HOUR_MS;
}
/** Whether a clock passed its target at `now`. */
export function isLate(clock, now, targets) {
    return now - clock.since >= targetMs(clock, targets);
}
/**
 * The clocks after a read of the repositories in `read`: each open thread waiting on us keeps its clock (and whether
 * it was reminded) while the wait it times is the same one, else starts a fresh one; a thread answered, closed or
 * gone stops its clock. A repository not read this time (it failed) keeps its clocks as they were. A clock past
 * REMIND_SHARE of its target that was never reminded is reminded now, once. Whom it is assigned to is kept while the
 * same wait runs, and cleared with a fresh one. Whether its author is an active contributor (`isContributor`) is read
 * at each step, so an author who becomes one mid-wait moves the target.
 */
export function stepClocks(before, read, threads, now, targets, isContributor = () => false) {
    const clocks = new Map([...before].filter(([, clock]) => !read.has(clock.repo)));
    const remind = [];
    for (const thread of threads) {
        const waiting = waitingPost(thread.posts);
        if (waiting === undefined) {
            continue;
        }
        const since = waiting.at;
        const kept = before.get(thread.ref);
        const same = kept?.since === since ? kept : undefined;
        const { tracker, repo, ref, kind, owner, title } = thread;
        const clock = { tracker, repo, ref, kind, owner, title, author: waiting.login, contributor: isContributor(waiting.login), assignedTo: same?.assignedTo ?? '', since, remindedAt: same?.remindedAt };
        if (clock.remindedAt === undefined && now - since >= targetMs(clock, targets) * REMIND_SHARE) {
            const reminded = { ...clock, remindedAt: now };
            remind.push(reminded);
            clocks.set(thread.ref, reminded);
        }
        else {
            clocks.set(thread.ref, clock);
        }
    }
    return { clocks, remind };
}
/**
 * An open issue as a thread: its opening post and its comments read, each as `mark` has it, one marked none left
 * out; `owner` answers it. Its kind by label (`security`, then `bug`, matched without case), else a comment on a
 * thread we hold (`held`: a task of ours tracks it), else a feature ask or question. Undefined for a closed one.
 */
export function issueThread(tracker, issue, ref, owner, held, mark) {
    if (issue.state !== 'open') {
        return undefined;
    }
    const opening = issue.createdAt === undefined ? [] : [{ at: issue.createdAt, login: issue.author, authorAssociation: issue.authorAssociation, authorKind: issue.authorKind }];
    return { tracker, repo: issue.repo, ref, kind: issueKind(issue.labels, held), owner, title: issue.title, posts: threadPosts([...opening, ...issue.comments], mark) };
}
/**
 * An open pull request as a `pull` thread: its opening and its comments and reviews read, each as `mark` has it, as
 * on an issue; `owner` answers it. Undefined for a merged or closed one, and for a draft: it asks nobody to look
 * yet, so its wait starts once it is marked ready.
 */
export function pullThread(tracker, pull, ref, owner, mark) {
    if (pull.state !== 'open' || pull.draft) {
        return undefined;
    }
    const opening = { at: pull.createdAt, login: pull.author, authorAssociation: pull.authorAssociation, authorKind: pull.authorKind };
    return { tracker, repo: pull.repo, ref, kind: 'pull', owner, title: pull.title, posts: threadPosts([opening, ...pull.posts], mark) };
}
/** A thread's posts as `mark` has them, one marked none (it neither starts nor stops a clock) left out. */
function threadPosts(posts, mark) {
    return posts.flatMap((post) => {
        const marked = mark(post);
        return marked === 'none' ? [] : [{ at: Date.parse(post.at), ours: marked === 'ours', login: post.login }];
    });
}
function issueKind(labels, held) {
    const has = (name) => labels.some((label) => label.toLowerCase() === name);
    if (has('security')) {
        return 'security';
    }
    if (has('bug')) {
        return 'bug';
    }
    return held ? 'comment' : 'feature';
}
/**
 * The format of the replies file this code writes: 2, each row naming its tracker, title, waiting author and
 * assignee (T5796). Format 1 was GitHub's clocks file: its rows read as GitHub's with those left empty, so an upgrade
 * keeps every running clock. A file in another format, or damaged, reads as no clock running.
 */
export const CLOCK_STATE_FORMAT = 2;
/** The only tracker format 1 ever kept clocks for. */
const FORMAT_1_TRACKER = 'github';
/** The clocks a file holds by ref; a damaged entry is left out, a damaged file reads as none. */
export function parseClocks(text) {
    return readClocks(text).clocks;
}
export function readClocks(text) {
    const record = parseObject(text.trim());
    const format = record?.[VERSION_FIELD];
    const list = format === 1 || format === CLOCK_STATE_FORMAT ? record?.['clocks'] : undefined;
    if (!Array.isArray(list)) {
        const newer = typeof format === 'number' && format > CLOCK_STATE_FORMAT;
        return { clocks: new Map(), state: newer ? 'newer' : 'unreadable', leftOut: 0 };
    }
    const clocks = list.flatMap((value) => clockOf(value, format === 1));
    return { clocks: new Map(clocks.map((clock) => [clock.ref, clock])), state: 'read', leftOut: list.length - clocks.length };
}
function clockOf(value, formatOne) {
    if (!isRecord(value)) {
        return [];
    }
    const { repo, ref, kind, owner, since, remindedAt, contributor } = value;
    const time = (at) => typeof at === 'number' && Number.isFinite(at);
    if (typeof repo !== 'string' || typeof ref !== 'string' || typeof owner !== 'string' || !isThreadKind(kind) || !time(since)) {
        return [];
    }
    const text = (field) => {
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
    // An older teamrig wrote no contributor field: its clocks run on their kind's target until the next step reads it.
    return [{ tracker, repo, ref, kind, owner, title, author, contributor: contributor === true, assignedTo, since, remindedAt: time(remindedAt) ? remindedAt : undefined }];
}
function isThreadKind(value) {
    return THREAD_KINDS.some((kind) => kind === value);
}
export function formatClocks(clocks) {
    return toJsonlLine({
        [VERSION_FIELD]: CLOCK_STATE_FORMAT,
        clocks: [...clocks.values()].map(({ tracker, repo, ref, kind, owner, title, author, contributor, assignedTo, since, remindedAt }) => ({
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
        })),
    });
}
/** How long a clock has run, in whole hours. */
export function waitedHours(clock, now) {
    return Math.floor((now - clock.since) / HOUR_MS);
}
/** The answerer's unwoken reminder at REMIND_SHARE of the target. */
export function reminderText(clock, now, zone, targets) {
    const due = new Date(dueAt(clock, targets));
    return (`GitHub ${clock.ref} (${kindWords(clock, targets)}) has waited ${waitedHours(clock, now)} h for an answer of ours, since ${zone.shortMinute(new Date(clock.since))}; ` +
        `answer it in words on GitHub by ${zone.shortMinute(due)}, its ${targetHoursOf(clock, targets)} h target, or GH-LATE goes to the lead`);
}
/** The lead's GH-LATE line for a clock past its target. */
export function lateText(clock, now, zone, targets) {
    return (`GH-LATE ${clock.ref} (${kindWords(clock, targets)}, ${answererOf(clock)}) has waited ${waitedHours(clock, now)} h for an answer of ours since ` +
        `${zone.shortMinute(new Date(clock.since))}, past its ${targetHoursOf(clock, targets)} h target: have ${answererOf(clock)} answer it on GitHub`);
}
/** How many refs a grouped line names before it gives the rest as a count (#1475). */
const GROUPED_REFS = 3;
/** When a clock's answer target falls. */
export function dueAt(clock, targets) {
    return clock.since + targetMs(clock, targets);
}
/** The first GROUPED_REFS of `clocks` as `named` words them, and ` and N more` for the rest. */
export function namedRefs(clocks, named) {
    const more = clocks.length - GROUPED_REFS;
    return `${clocks.slice(0, GROUPED_REFS).map(named).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}
/**
 * One owner's reminders of one sync as one unwoken line (#1475): a thread alone as `reminderText` words it, several
 * as their count and the first few by when each falls due, so many open threads never flood the owner's inbox.
 */
export function remindersText(clocks, now, zone, targets) {
    const [only] = clocks;
    if (only !== undefined && clocks.length === 1) {
        return reminderText(only, now, zone, targets);
    }
    const byDue = [...clocks].sort((a, b) => dueAt(a, targets) - dueAt(b, targets));
    return (`${clocks.length} GitHub threads wait for an answer of ours: ${namedRefs(byDue, (clock) => `${clock.ref} (${kindWords(clock, targets)}, by ${zone.shortMinute(new Date(dueAt(clock, targets)))})`)}; ` +
        'answer each in words on GitHub by its target, or GH-LATE goes to the lead');
}
/** The lead's one GH-LATE line for every late clock (#1475): one as `lateText` words it, several as their count and the oldest few. */
export function lateGroupText(clocks, now, zone, targets) {
    const [only] = clocks;
    if (only !== undefined && clocks.length === 1) {
        return lateText(only, now, zone, targets);
    }
    const oldest = [...clocks].sort((a, b) => a.since - b.since);
    return (`GH-LATE ${clocks.length} GitHub threads waited past their answer target for an answer of ours, oldest first: ` +
        `${namedRefs(oldest, (clock) => `${clock.ref} (${kindWords(clock, targets)}, ${answererOf(clock)}, ${waitedHours(clock, now)} h)`)}: have their owners answer them on GitHub`);
}
/** The late clock whose target passed last: a grouped GH-LATE is told again only when a newer wait goes late (#1475). */
export function newestLate(clocks, targets) {
    return clocks.reduce((newest, clock) => (newest === undefined || dueAt(clock, targets) > dueAt(newest, targets) ? clock : newest), undefined);
}
