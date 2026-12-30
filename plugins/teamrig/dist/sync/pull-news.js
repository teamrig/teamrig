import { plainLine } from "../core/printable.js";
import { formatUtcMinute, MS_PER_HOUR } from "../core/time.js";
import { branchTaskIn, shownLine, storedText } from "../outside-text/gateway.js";
import { cut } from "../register/views.js";
import { isOutsidePerson } from "./contributors.js";
import { cutTitle, issuePriority, issueRef } from "./map.js";
import { isInsideAuthor, isOurAuthor } from "./trust.js";
/** What a pull request that just opened is compared with, so one opened already conflicting or failing says so. */
const FRESH = { mergeable: 'mergeable', checks: 'none', review: 'none' };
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
 * says so, but for one whose checks are pending meanwhile.
 */
export function pullEvents(before, open, changed) {
    const marks = new Map((before?.open ?? []).map((mark) => [mark.number, mark]));
    const ended = new Map();
    for (const pull of changed) {
        if (pull.state !== 'open' && !ended.has(pull.number)) {
            ended.set(pull.number, pull);
        }
    }
    const events = [];
    const after = [];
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
        const now = { number: pull.number, mergeable: pull.mergeable === 'unknown' ? (last?.mergeable ?? 'unknown') : pull.mergeable, checks: pull.checks, review: pull.review, ...failure.kept };
        if (last !== undefined) {
            events.push(...changes(last, now, failure.starts).map((kind) => ({ kind, pull })));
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
export function owingLogs(repo, watch, owed) {
    return { ...watch, open: watch.open.map((mark) => (owed.has(issueRef(repo, mark.number)) ? { ...mark, logOwed: true } : mark)) };
}
/**
 * `news` (each session's events) without what another sync told since this one read the state it compared with:
 * `told` is the watch of each repository as the state holds it now, under the lock. An event stays while the same
 * pull request compared with that watch is still that news, so an unchanged state drops nothing. A session left with
 * no event is left out.
 */
export function untoldNews(news, told) {
    return new Map([...news].map(([to, events]) => [to, events.flatMap((event) => untoldEvent(event, told.get(event.pull.repo)))]).filter(([, events]) => events.length > 0));
}
/** `event` while `watch` does not show it told; a failure whose log the other sync said would follow becomes that log's line. */
function untoldEvent(event, watch) {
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
/**
 * Failing checks are news once per head commit and failed job: a run's jobs end one by one and a re-run turns the
 * checks pending, so their state alone would tell one failure again and again (T8209). On the head already told,
 * checks failing again are news only for a failed job not told yet (a re-run's job has a new id) or when no failed job
 * is named (a status context); another head's failure always is. Checks that never stopped failing are news again for
 * a job not told yet only while every told one still failing is a cancelled job, as such a job may say nothing of the
 * change and would hide the first real failure. Without a head read, or a head told before, they are
 * news when they start. The jobs failing at a first read, or under a mark that kept none, count as told.
 */
function failureStep(last, pull) {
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
function startsFailing(last, head, toldHere, failed) {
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
/** The events a mark's change makes: each state that starts with it; `failureStarts` says whether its failing checks do. */
function changes(last, now, failureStarts) {
    return [
        ...(now.mergeable === 'conflicting' && last.mergeable !== 'conflicting' ? ['conflict'] : []),
        ...(failureStarts ? ['checks-failing'] : []),
        ...(now.checks === 'passing' && (last.checks === 'failing' || last.checks === 'pending') ? ['checks-passing'] : []),
        ...(now.review !== last.review && now.review === 'approved' ? ['approved'] : []),
        ...(now.review !== last.review && now.review === 'changes-requested' ? ['changes-requested'] : []),
    ];
}
/** Whether `time` is after `cursor`; every time is after no cursor (a repository that had no pull request yet). */
function isAfter(time, cursor) {
    return cursor === undefined || Date.parse(time) > Date.parse(cursor);
}
/** The newest of `times` and `cursor`, or undefined when there is none. */
function newest(times, cursor) {
    return [...times, ...(cursor === undefined ? [] : [cursor])].reduce((best, time) => (best === undefined || Date.parse(time) > Date.parse(best) ? time : best), undefined);
}
/**
 * Who hears about `pull`: the owner of the task its branch names (`t<id>-...`, worktree/branch-task.ts), when it is a
 * branch of the repository itself by one of the team's own authors (`isOurAuthor`), else `watcher`. A fork's
 * branch name, or anyone else's, is theirs to choose, so it never routes news to a session.
 */
export function pullRecipient(pull, ours, ownerOf, watcher) {
    return branchOwner(pull, ours, ownerOf) ?? watcher;
}
/** The owner of the task one of our authors' own branch names (`ownBranchTask`); undefined when the pull request goes to the watcher. */
function branchOwner(pull, ours, ownerOf) {
    const task = ownBranchTask(pull, ours);
    return task === undefined ? undefined : ownerOf(task);
}
/**
 * The import steps that give each new pull request going to the watcher (`pullRecipient`: a fork's, an outside
 * author's, or one on a branch naming no task with an owner) a task of the watcher's, so it sits on a list until
 * someone answers it, not only in an inbox line. Its ref is the pull request's and it is due at a contributor's pull
 * request's answer target (clock.ts) after it opened. A ref a task holds gets none, so a second read adds no twin.
 */
export function pullTasks(events, at) {
    const steps = [];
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
function pullTaskInput(pull, ref, at) {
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
    const exempt = isOutsidePerson(pull, at.ours) ? { exempt: true } : {};
    return { title: cutTitle(shown, at.rules.maxTitle), description, owner: at.watcher, ref, priority: issuePriority([], at.rules.priorities), due, ...exempt };
}
/**
 * Everyone who hears about a pull request: its `recipient` (`pullRecipient`), then the `holder`, the owner of a task
 * whose ref links it, and its `followers` (follows.ts), those two as followers: the pull request's needs are its
 * recipient's to wake for. A session is listed once, as the first it is.
 */
export function pullListeners(recipient, linked, followers) {
    const listeners = [{ to: recipient, followed: false }];
    for (const to of [...linked, ...followers]) {
        if (!listeners.some((listener) => listener.to === to)) {
            listeners.push({ to, followed: true });
        }
    }
    return listeners;
}
/** The task one of our authors' own branch of the repository names (`t<id>-...`); undefined for a fork, anyone else or another branch name. */
export function ownBranchTask(pull, ours) {
    return pull.fork || !isOurAuthor(pull.authorAssociation, pull.author, ours) ? undefined : branchTaskIn(pull.head);
}
/** The events of each listener, in the order first seen (`pullListeners`); a follower gets its own copy, marked `followed`. */
export function eventsByRecipient(events, listenersOf) {
    const byRecipient = new Map();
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
const EVENT_WORDS = {
    opened: 'opened',
    merged: 'merged',
    closed: 'closed unmerged',
    conflict: 'conflicts with its base',
    'checks-failing': 'checks failing',
    'ci-log': 'log of its failing checks is out',
    'checks-passing': 'checks passing',
    approved: 'approved',
    'changes-requested': 'changes requested',
};
/**
 * The inbox line for `events`, one entry per pull request in the order first seen, at most NAMED_PULLS named and
 * the rest counted. A title is outside input: quoted, as data, and cut short. Failing checks with an excerpt name
 * each failed job and step, quoted and cut the same way, and the file holding its log's end. It wakes the session only for what
 * needs its hand now (T3021 section 3): a conflict, failing checks, their log once it is out or changes requested on a session's own pull
 * request (one of our authors' branch that names a task, `ownBranchTask`). The rest (a merge, a close, an approval,
 * checks passing, an outsider's conflict or red checks, which are the outsider's to fix, anything a follower hears,
 * and an outsider's new pull request, which is intake work for the watcher, githubWatcher, answered by its target, not
 * at once; waking the lead for each cost a full turn of its context) waits for the session's next turn. Anyone not
 * one of `ours` counts as an outsider, a collaborator too. Checks failing only for jobs no step of which ran
 * (`PullEvent.untaken`) wake no one either: the change has nothing to fix.
 */
export function pullNewsText(events, ours) {
    const byPull = new Map();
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
function wakes(kind, pull, ours) {
    switch (kind) {
        case 'conflict':
        case 'checks-failing':
        case 'ci-log':
        case 'changes-requested':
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
function conflictFix(pull, ours) {
    return isOurAuthor(pull.authorAssociation, pull.author, ours)
        ? 'rebase it onto the newest base and push it back to the same branch with --force-with-lease'
        : `teamrig pr conflicts ${pull.repo}#${pull.number} names its files: comment the rebase it needs, or take it over`;
}
/** Failing checks that say nothing of the change: the jobs no step of which ran, and the summary job red because of them. */
function untakenWords(untaken, pull) {
    const quoted = (names) => names.map((name) => JSON.stringify(cut(shownLine(name), JOB_CHARS))).join(', ');
    const summary = pull.failedJobs.filter(({ cancelled }) => cancelled !== true).map(({ name }) => name);
    const beside = summary.length === 0 ? '' : `, and ${quoted(summary)}, which started after every other check had ended`;
    return `checks failing only for ${quoted(untaken)}, cancelled before any step ran${beside}: nothing of the change failed; teamrig ci rerun starts it again`;
}
function eventWords({ kind, pull, ci, untaken }, ours) {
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
        return EVENT_WORDS[kind];
    }
    const by = pull.author === '' ? 'a deleted account' : pull.author;
    const where = [...(isOurAuthor(pull.authorAssociation, pull.author, ours) ? [] : ['outside']), ...(pull.fork ? ['fork'] : []), ...(pull.draft ? ['draft'] : [])];
    return `opened by ${by}${where.length > 0 ? ` (${where.join(', ')})` : ''}`;
}
