import { join } from 'node:path';
import { parseClocks } from "../sync/clock.js";
import { owedLine, owedReplies } from "../sync/replies.js";
import { githubState } from "./github-state.js";
/**
 * Where an older teamrig kept the response clocks before the team's tracker-neutral replies file (T5796), newest
 * first: GitHub's connector folder (T5114), then the team's state folder. Each is format 1, read as GitHub's.
 */
export function earlierReplies(paths) {
    return [join(githubState(paths).dir, 'clocks.json'), join(paths.state, 'github-clocks.json')];
}
/**
 * The running clocks of the team's replies file, or, while no sync has written it yet, of the newest file an older
 * teamrig left, so an upgrade keeps every clock. The older file is left where it is: a tab still running the older
 * teamrig may write it until it restarts, and nothing newer reads it once the replies file exists.
 */
export async function readReplies(files, paths) {
    for (const path of [paths.replies, ...earlierReplies(paths)]) {
        const text = await files.read(path);
        if (text !== undefined) {
            return parseClocks(text);
        }
    }
    return new Map();
}
/**
 * The start's one `REPLIES OWED` line for session `id` (sync/replies.ts owedLine), undefined when it owes none or the
 * replies file cannot be read: a start, and the hook's start note above all, must still reach the session.
 */
export async function repliesOwedLineOf(files, paths, targets, id, now, zone) {
    try {
        return owedLine(owedReplies(await readReplies(files, paths), id, now, targets), zone);
    }
    catch {
        return undefined;
    }
}
