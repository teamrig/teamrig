import { SecretScanner } from "../../core/secrets.js";
import { answererOf, formatClocks, issueThread, pullThread, remindersText, stepClocks } from "../../sync/clock.js";
import { issueOwner, issueRef } from "../../sync/map.js";
import { postLine } from "../../inbox/inbox.js";
import { GITHUB_ACTOR } from "../../register/policy.js";
import { fileLockOf } from "../file-locks.js";
import { teamZone } from "../kit.js";
import { inboxDepsOf } from "./inbox.js";
import { githubState } from "../github-state.js";
import { readReplies } from "../replies-state.js";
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
 * other by the import's owner rule. Each post is what `mark`, the tracker's marking (clockMarking), makes it.
 */
export function repoThreads(tracker, issues, tasks, rules, mark) {
    const holders = new Map();
    for (const task of tasks) {
        if (task.ref !== null && !holders.has(task.ref)) {
            holders.set(task.ref, task.owner);
        }
    }
    return issues.flatMap((issue) => {
        const ref = issueRef(issue.repo, issue.number);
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
 * Steps the clocks over the repositories in `read` and posts the reminders due now, unwoken: one line per owner,
 * naming its count and first few when several fall due at once (#1475). Gives one line per owner reminded and per
 * one the inbox refused.
 */
export async function recordClocks(runtime, kit, config, read, threads) {
    const now = runtime.clock.now();
    const remind = await fileLockOf(runtime, githubState(kit.paths).syncLock, config.lock).run(async () => {
        const step = stepClocks(await readReplies(runtime.files, kit.paths), read, threads, now, config.replies.targetHours);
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
        const problem = await postLine(inboxes, secrets, { to: owner, from: GITHUB_ACTOR, text: remindersText(clocks, now, zone, config.replies.targetHours), now: new Date(now) });
        const what = clocks.length === 1 ? `${clocks[0]?.ref} waits` : `${clocks.length} GitHub threads wait`;
        lines.push(problem === undefined ? `REMINDED ${owner}: ${what} on an answer` : `INBOX ${owner}: not posted: ${problem}`);
    }
    return lines;
}
