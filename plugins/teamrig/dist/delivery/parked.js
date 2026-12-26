import { join } from 'node:path';
import { isTemporaryName } from "../core/files.js";
import { isRecord, isStringArray, stringField } from "../core/guards.js";
/** The folder of parked steps, inside the detached folder (`detachedDirOf`). */
export const PARKED_DIR = 'parked';
/** The suffix of a parked step's file. */
export const PARKED_SUFFIX = '.parked.json';
/** The parked step's format; a field added is a new format (CONTRIBUTING, Stored files). */
export const PARKED_FORMAT = 1;
/**
 * The format of a step queued after another run (`queue --after-run`, T7656): format 1 and `after`. Only such a step
 * is written in it, so a teamrig from before it still runs every other step, and leaves this one, unread, to a newer one.
 */
export const PARKED_AFTER_FORMAT = 2;
/**
 * The format of a quiet step (`queue --detach --quiet`), queued after a run or not: format 1 or 2 and `quiet`. Only such
 * a step is written in it: a dispatcher from before `--quiet` would end the step as a usage error in its log alone, so
 * it leaves the step, unread, to a newer one.
 */
export const PARKED_QUIET_FORMAT = 3;
/** The parked folder of the detached folder `detachedDir`. */
export function parkedDirOf(detachedDir) {
    return join(detachedDir, PARKED_DIR);
}
/** The file of the parked step `id` in the parked folder `dir`. */
export function parkedPathOf(dir, id) {
    return join(dir, `${id}${PARKED_SUFFIX}`);
}
export function formatParked(step) {
    return `${JSON.stringify(step)}\n`;
}
/** `value` as an environment, or undefined when one of its values is not text. */
function envOf(value) {
    if (!isRecord(value)) {
        return undefined;
    }
    const env = {};
    for (const [name, text] of Object.entries(value)) {
        if (typeof text !== 'string') {
            return undefined;
        }
        env[name] = text;
    }
    return env;
}
/** The parked step in `text`, or undefined when it is not one. */
export function parseParked(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    return parkedOf(value);
}
/** `value` read as a parked step, or undefined when it is not one: for a file that holds a step inside it (claims.ts). */
export function parkedOf(value) {
    if (!isRecord(value) || (value['v'] !== PARKED_FORMAT && value['v'] !== PARKED_AFTER_FORMAT && value['v'] !== PARKED_QUIET_FORMAT)) {
        return undefined;
    }
    const record = value;
    const after = stringField(record, 'after');
    const quiet = value['v'] === PARKED_QUIET_FORMAT;
    if (quiet !== (value['quiet'] === true)) {
        return undefined;
    }
    // A quiet step may follow a run or none; an `after` that is no text would else start it before the run it follows ends.
    const afterFits = quiet ? value['after'] === after : (value['v'] === PARKED_AFTER_FORMAT) === (after !== undefined);
    if (!afterFits) {
        return undefined;
    }
    const [id, team, session, what, log, cwd, parkedAt] = ['id', 'team', 'session', 'what', 'log', 'cwd', 'parkedAt'].map((key) => stringField(record, key));
    const argv = record['argv'];
    const env = envOf(record['env']);
    if (id === undefined || team === undefined || session === undefined || what === undefined || log === undefined || cwd === undefined || parkedAt === undefined || !isStringArray(argv) || env === undefined) {
        return undefined;
    }
    const step = { v: PARKED_FORMAT, id, team, session, what, log, argv, cwd, env, parkedAt };
    const following = after === undefined ? step : { ...step, v: PARKED_AFTER_FORMAT, after };
    return quiet ? { ...following, v: PARKED_QUIET_FORMAT, quiet } : following;
}
/** Parks a step in the parked folder `dir`: written whole (write then rename), so a dispatcher never reads half of it. */
export async function park(files, dir, step) {
    const path = parkedPathOf(dir, step.id);
    await files.write(path, formatParked(step));
    return path;
}
/**
 * Whether the parked folder `dir` holds a step of any team, so a dispatcher is still needed. `skip` holds the paths a
 * dispatcher already found are no step (`claimParked`'s unreadable): they would keep it running with nothing to run.
 */
export async function hasParked(files, dir, skip = new Set()) {
    return (await files.list(dir)).some((name) => name.endsWith(PARKED_SUFFIX) && !isTemporaryName(name) && !skip.has(join(dir, name)));
}
/**
 * The step parked in `dir` that waits for run `id` (`queue --after-run`, T7656), or undefined when none does: the run
 * that passes tells its session that step runs next, and wakes it only when that step is quiet and so will not.
 */
export async function parkedAfter(files, dir, id) {
    for (const name of (await files.list(dir)).sort()) {
        if (!name.endsWith(PARKED_SUFFIX) || isTemporaryName(name)) {
            continue;
        }
        const text = await files.read(join(dir, name));
        const step = text === undefined ? undefined : parseParked(text);
        if (step?.after === id) {
            return step;
        }
    }
    return undefined;
}
const NONE_PENDING = async () => false;
const NO_HOLD = async () => undefined;
/**
 * Takes every parked step in `dir`, oldest first: each is read, then removed, and only a step whose removal this
 * call made is taken, so of two dispatchers that both read one, only one runs it. `hold` writes the caller's claim
 * before the removal, and the claim is removed again when the removal was another's. A file that is no parked step is
 * left and named, for the caller to report, never run. A step queued after a run (`after`) is left while that run is
 * `pending`, or was taken by this call, so it starts only once that run ended.
 */
export async function claimParked(files, dir, pending = NONE_PENDING, hold = NO_HOLD) {
    const steps = [];
    const unreadable = [];
    let held = 0;
    for (const name of (await files.list(dir)).sort()) {
        if (!name.endsWith(PARKED_SUFFIX) || isTemporaryName(name)) {
            continue;
        }
        const path = join(dir, name);
        const text = await files.read(path);
        if (text === undefined) {
            continue;
        }
        const step = parseParked(text);
        if (step === undefined) {
            unreadable.push(path);
            continue;
        }
        const after = step.after;
        if (after !== undefined && (steps.some(({ id }) => id === after) || (await pending(after)))) {
            held += 1;
            continue;
        }
        const claim = await hold(step);
        if (await files.remove(path)) {
            steps.push(step);
        }
        else if (claim !== undefined) {
            await files.remove(claim);
        }
    }
    return { steps: steps.sort((a, b) => a.parkedAt.localeCompare(b.parkedAt)), unreadable, held };
}
