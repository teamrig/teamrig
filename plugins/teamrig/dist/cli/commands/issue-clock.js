import { SecretScanner } from "../../core/secrets.js";
import { answererOf, formatClocks, issueThread, pullThread, remindersText, remindWakes, stepClocks } from "../../sync/clock.js";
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
/**
 * Steps the clocks over the repositories in `read` and posts the reminders due now: one line per owner, naming its
 * count and first few when several fall due at once (#1475). The line wakes its owner when one of its clocks runs on
 * the active contributor clock (sync/clock.ts remindWakes) and the team wakes at all, else it is unwoken. The
 * contributors file takes the authors of `authors.pulls` first, under the same lock. Gives one line per owner
 * reminded and per one the inbox refused.
 */
export async function recordClocks(runtime, kit, config, read, threads, authors) {
    const now = runtime.clock.now();
    const state = githubState(kit.paths);
    const remind = await fileLockOf(runtime, state.syncLock, config.lock).run(async () => {
        const record = recordAuthors(parseAuthors((await runtime.files.read(state.contributors)) ?? ''), authors.pulls, authors.ours, now, config.replies.activeDays);
        await runtime.files.write(state.contributors, formatAuthors(record));
        const isContributor = (login) => isActiveContributor(login, record, config.replies, now);
        const step = stepClocks(await readReplies(runtime.files, kit.paths), read, threads, now, config.replies, isContributor);
        await runtime.files.write(kit.paths.replies, formatClocks(step.clocks));
        return step.remind;
    });
    const inboxes = inboxDepsOf(runtime, kit.paths).inboxes;
    const secrets = new SecretScanner(config.register.secretPatterns);
    const zone = teamZone(config, runtime);
    const lines = [];
    const byOwner = new Map();
    for (const clock of remind) {
        const answerer = answererOf(clock);
        byOwner.set(answerer, [...(byOwner.get(answerer) ?? []), clock]);
    }
    for (const [owner, clocks] of byOwner) {
        const text = remindersText(clocks, now, zone, config.replies);
        const wakes = config.wake.enabled && clocks.some((clock) => remindWakes(clock, config.replies));
        const line = { to: owner, from: GITHUB_ACTOR, text };
        const problem = wakes ? await postUrgentLine(runtime, kit, config, line) : await postLine(inboxes, secrets, { ...line, now: new Date(now) });
        const what = clocks.length === 1 ? `${clocks[0]?.ref} waits` : `${clocks.length} threads wait`;
        lines.push(problem === undefined ? `REMINDED ${owner}${wakes ? ' (wakes)' : ''}: ${what} on an answer` : `INBOX ${owner}: not posted: ${problem}`);
    }
    return lines;
}
