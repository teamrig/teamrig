import { errorMessage } from "../core/guards.js";
import { countProblem, screenReads, sourceCounts } from "./documents.js";
import { writeIndexFile } from "./fts-file.js";
import { IndexFolder } from "./index-folder.js";
/**
 * The build lock's timings (`buildLockPath`). A build refreshes its hold between its steps but not inside one, so the
 * limit is far past the longest step; a lock whose process is gone is taken over at once. A build never waits.
 */
export const RECALL_BUILD_LOCK = { ttlMs: 900_000, pollMs: 50, waitMs: 0 };
const TAKEN_OVER = 'another build took this one over';
/**
 * Builds the index anew into a file of its own and points to it once it is complete and its counts add up. Whatever
 * goes wrong before that is told in the report and leaves the index in use as it was.
 */
export async function buildFtsIndex(deps) {
    let hold;
    try {
        hold = await deps.lock.hold();
    }
    catch (error) {
        return kept(deps, errorMessage(error));
    }
    if (hold === undefined) {
        return { state: 'busy' };
    }
    try {
        return await buildHeld(deps, hold);
    }
    finally {
        // A lock that cannot be removed goes stale with this process, and the build is done either way.
        await hold.release().catch(() => undefined);
    }
}
async function buildHeld(deps, hold) {
    const { files, folder: path, sources, secrets, clock } = deps;
    const folder = new IndexFolder(files, path);
    const file = folder.fileOf(deps.newId());
    let counts = [];
    try {
        await folder.sweep();
        const builtAt = clock.now();
        const screened = screenReads(await sources(), secrets);
        if (!(await hold.refresh())) {
            return kept(deps, TAKEN_OVER);
        }
        await files.makeFolder(path);
        counts = sourceCounts(screened.reads, writeIndexFile(folder.pathOf(file), screened));
        // Asked again right before the pointer moves: a build that took this one over has removed its file.
        const problem = countProblem(counts) ?? ((await hold.refresh()) ? undefined : TAKEN_OVER);
        if (problem !== undefined) {
            await folder.drop(file);
            return kept(deps, problem, counts);
        }
        await folder.point(file, builtAt);
    }
    catch (error) {
        await folder.drop(file);
        return kept(deps, errorMessage(error), counts);
    }
    return { state: 'built', sources: counts, left: await folder.sweep() };
}
/** The report of a build that changed nothing. An error may quote what it could not read, so it is held to the secret shapes too. */
function kept({ secrets }, why, sources = []) {
    return { state: 'kept', why: secrets.hitsIn(why).length > 0 ? 'an error that names a value that looks like a secret' : why, sources };
}
