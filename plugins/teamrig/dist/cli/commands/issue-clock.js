import { writableObject } from "../../core/jsonl.js";
import { SecretScanner } from "../../core/secrets.js";
import { answererOf, CLOCK_STATE_FORMAT, firstToldOf, formatClocks, issueThread, ownerFirstOf, pullThread, remindersText, remindWakes, stepClocks, toldsText, } from "../../sync/clock.js";
import { formatAuthors, isActiveContributor, parseAuthors, recordAuthors } from "../../sync/contributors.js";
import { issueOwner, issueRef } from "../../sync/map.js";
import { postLine } from "../../inbox/inbox.js";
import { GITHUB_ACTOR } from "../../register/policy.js";
import { fileLockOf } from "../file-locks.js";
import { teamZone } from "../kit.js";
import { inboxDepsOf } from "../inbox-deps.js";
import { githubState } from "../github-state.js";
import { readReplies } from "../replies-state.js";
import { postUrgentLine } from "../urgent-line.js";
/**
 * The response clock's reading of `tracker`'s posts, with the team's logins `ours` bound (issues/host.ts PostMarks).
 * A tracker without `clocks` cannot tell the team's posts from others', so the clock times none of its threads and
 * keeps every clock it holds as it was.
 */
export function clockMarking(tracker, ours) {
    const marks = tracker.clocks;
    if (marks === undefined) {
        return { kind: 'off', line: `OFF response clock: ${tracker.name} cannot tell the team's posts from others', so no thread's wait is timed` };
    }
    return { kind: 'marks', mark: (post) => marks.markPost(post, ours) };
}
/**
 * The open issues of one repository of `tracker` read as threads: one a task tracks is held and answered by that task's owner, any
 * other by the import's owner rule. Each post is what `mark`, the tracker's marking (clockMarking), makes it. `refOf`
 * names an issue as the task list does (GitHub's issueRef, another tracker's ref codec); one it cannot name is no thread.
 */
export function repoThreads(tracker, issues, tasks, rules, mark, refOf) {
    const holders = new Map();
    for (const task of tasks) {
        if (task.ref !== null && !holders.has(task.ref)) {
            holders.set(task.ref, task.owner);
        }
    }
    return issues.flatMap((issue) => {
        const ref = refOf(issue);
        if (ref === undefined) {
            return [];
        }
        const holder = holders.get(ref);
        return issueThread(tracker, issue, ref, holder ?? issueOwner(issue, rules), holder !== undefined, mark) ?? [];
    });
}
/**
 * The open pull requests of one repository of `tracker` read as `pull` threads, each once, answered by whom its news goes to: the
 * owner of the task one of our own branches names, else `watcher` (sync/pull-news.ts pullRecipient). Give it the
 * open read's pull requests: only that read carries their posts (adapters/connectors/github/queries.ts).
 */
export function pullThreads(tracker, pulls, recipientOf, mark) {
    const seen = new Set();
    return pulls.flatMap((pull) => {
        const ref = issueRef(pull.repo, pull.number);
        if (seen.has(ref)) {
            return [];
        }
        seen.add(ref);
        return pullThread(tracker, pull, ref, recipientOf(pull), mark) ?? [];
    });
}
/** Whose threads' owners are told GH-LATE before the lead: the team's sessions but the lead (sync/clock.ts). */
export function teamOwnerFirst(config) {
    return ownerFirstOf(config.sessions, config.roles.lead);
}
/**
 * Steps the clocks over the repositories in `read` and posts the reminders and the owners' GH-LATE lines due now: one
 * line of each per owner, naming its count and first few when several fall due at once (#1475). Either line wakes its
 * owner when one of its clocks runs on the active contributor clock (sync/clock.ts remindWakes) and the team wakes at
 * all, else it is unwoken: a GH-LATE line told at the target stands in for a reminder a wait first read past it never
 * got. The contributors file takes the authors of `authors.pulls` first, under the same lock. Gives one line per owner
 * reminded or told and per one the inbox refused. A replies file a newer teamrig wrote is refused before the write
 * (`NewerDataError`), so its fields are never dropped.
 */
export async function recordClocks(runtime, kit, config, read, threads, authors) {
    const now = runtime.clock.now();
    const state = githubState(kit.paths);
    const ownerFirst = teamOwnerFirst(config);
    const file = kit.paths.replies;
    const step = await fileLockOf(runtime, state.syncLock, config.lock).run(async () => {
        writableObject(file, await runtime.files.read(file), CLOCK_STATE_FORMAT);
        const record = recordAuthors(parseAuthors((await runtime.files.read(state.contributors)) ?? ''), authors.pulls, authors.ours, now, config.replies.activeDays);
        await runtime.files.write(state.contributors, formatAuthors(record));
        const isContributor = (login) => isActiveContributor(login, record, config.replies, now);
        const next = stepClocks(await readReplies(runtime.files, kit.paths), read, threads, now, config.replies, ownerFirst, isContributor);
        await runtime.files.write(file, formatClocks(next.clocks));
        return next;
    });
    const inboxes = inboxDepsOf(runtime, kit.paths).inboxes;
    const secrets = new SecretScanner(config.register.secretPatterns);
    const zone = teamZone(config, runtime);
    const lines = [];
    const post = async (owner, clocks, text) => {
        const wakes = config.wake.enabled && clocks.some((clock) => remindWakes(clock, config.replies));
        const line = { to: owner, from: GITHUB_ACTOR, text };
        return { problem: wakes ? await postUrgentLine(runtime, kit, config, line) : await postLine(inboxes, secrets, { ...line, now: new Date(now) }), wakes };
    };
    for (const [owner, clocks] of bySession(step.remind, answererOf)) {
        const { problem, wakes } = await post(owner, clocks, remindersText(clocks, now, zone, config.replies, ownerFirst));
        const what = clocks.length === 1 ? `${clocks[0]?.ref} waits` : `${clocks.length} threads wait`;
        lines.push(problem === undefined ? `REMINDED ${owner}${wakes ? ' (wakes)' : ''}: ${what} on an answer` : `INBOX ${owner}: not posted: ${problem}`);
    }
    // A told clock has a session told first (sync/clock.ts stepClocks); the owner stands in only to keep the type whole.
    for (const [owner, clocks] of bySession(step.tell, (clock) => firstToldOf(clock, ownerFirst) ?? clock.owner)) {
        const { problem, wakes } = await post(owner, clocks, toldsText(clocks, now, zone, config.replies, ownerFirst));
        const what = clocks.length === 1 ? `${clocks[0]?.ref} is past its` : `${clocks.length} threads are past their`;
        lines.push(problem === undefined ? `TOLD ${owner}${wakes ? ' (wakes)' : ''}: ${what} answer target` : `INBOX ${owner}: not posted: ${problem}`);
    }
    return lines;
}
/** Clocks by the session `of` names for each, in the order each session first comes. */
function bySession(clocks, of) {
    const sessions = new Map();
    for (const clock of clocks) {
        const session = of(clock);
        sessions.set(session, [...(sessions.get(session) ?? []), clock]);
    }
    return sessions;
}
