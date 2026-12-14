import { isAbsolute, join, relative } from 'node:path';
import { CLIENT_MANIFEST } from "../exec/client-integrity.js";
import { installKitVersion, kitVersionsFolder, settledKitInstall } from "./kit-versions.js";
/**
 * The kit home's install lock as a session start takes it: never waited on, since a start that finds it held leaves
 * the copy to the start holding it. Its TTL outlasts a slow copy of a release (about 6 MB) to a busy disk.
 */
export const KIT_INSTALL_LOCK = { ttlMs: 300_000, pollMs: 50, waitMs: 0 };
/**
 * The install lock as `teamrig kit use` and `teamrig kit prune` take it: they wait up to 30 s, so a session start's
 * copy in progress delays the person's command rather than refusing it, and refuse past that.
 */
export const KIT_COMMAND_LOCK = { ttlMs: 300_000, pollMs: 100, waitMs: 30_000 };
/** The install lock: `<kit home>/versions.lock`, beside the folder it guards. */
export function kitInstallLockPath(kitHome) {
    return join(kitHome, 'versions.lock');
}
/** Whether `path` is `folder` or inside it. */
function isWithin(folder, path) {
    const rel = relative(folder, path);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
/**
 * Copies the running client into `versions/<version>` and names it current (kit-versions.ts), so a host whose hooks
 * run from the kit home runs this version next: at a session start, and by `teamrig kit install`. It copies only the client's own root, which is why
 * it runs with no exec guard. A client running from the kit's versions folder copies nothing: it is installed already.
 */
export async function installRunningKit(install) {
    return (await skippedRunningKit(install)) ?? installKitVersion({ ...install, from: install.clientRoot });
}
/** Why the running client copies nothing into the kit home, or undefined when it is a release to install. */
async function skippedRunningKit(read) {
    const { files, kitHome, clientRoot } = read;
    if (isWithin(kitVersionsFolder(kitHome), clientRoot)) {
        return { kind: 'skipped', why: 'runs-from-kit' };
    }
    if ((await files.read(join(clientRoot, CLIENT_MANIFEST))) === undefined) {
        return { kind: 'skipped', why: 'no-integrity-list' };
    }
    return undefined;
}
/**
 * Reads, with no lock and no write, whether `installRunningKit` has work to do: a skip or an install that finds
 * everything in place is settled, its outcome the one the install would return; anything else is a copy (or a move of
 * `current`), which a session start leaves to a hidden process, as a copy of a release can outlast the start's hook.
 */
export async function planRunningKit(read) {
    const outcome = (await skippedRunningKit(read)) ?? (await settledKitInstall({ ...read, from: read.clientRoot }));
    return outcome === undefined ? { kind: 'copy' } : { kind: 'settled', outcome };
}
/**
 * The session-start note of an install that left `current` elsewhere, named each time so it is never silent: a pin, or
 * an older plugin (a move from the preview channel back to stable) whose version an install never moves down to;
 * else undefined.
 */
export function kitSelfInstallNote(outcome) {
    return outcome.kind === 'pinned' || outcome.kind === 'older' ? keptAsideNote(outcome) : undefined;
}
/** Why `current` stays where it is after a kept-aside install, and the `teamrig kit use` line that moves it. */
export function keptAsideNote(outcome) {
    return outcome.kind === 'pinned'
        ? `teamrig pinned at ${outcome.pinned}; ${outcome.version} is installed; \`teamrig kit use --latest\` moves to it.`
        : `teamrig ${outcome.current} stays current; this plugin's ${outcome.version} is older and kept; \`teamrig kit use ${outcome.version}\` moves to it.`;
}
/** What a session start or `teamrig kit install` says of a kept copy that failed its check and was copied again. */
export function kitRepairNote(why) {
    return `a damaged kept copy was copied again: ${why}`;
}
/** Why an install copied a damaged kept copy again, or undefined for one that found it whole or copied nothing. */
export function kitRepairOf(outcome) {
    return 'repaired' in outcome ? outcome.repaired : undefined;
}
/**
 * The restore log's line for a copy about to start, naming a copy an earlier process stopped partway (killed, or the
 * machine shut down): the next line names its outcome, so a copy with no outcome line after it was stopped again.
 */
export function kitCopyLogLine(copy) {
    return copy.stopped
        ? `kit: copying ${copy.version} again: a stopped copy (versions/${copy.version}.partial) was left`
        : `kit: copying ${copy.version}`;
}
/**
 * What an install changed, repaired or refused, as the restore log says it after the name of what ran it (a session
 * start's `kit:`, or a person's `kit install:`); undefined for one that did nothing. A repair is always named, even on
 * an install that left `current` as it was.
 */
export function kitInstallOutcomeText(outcome) {
    const why = kitRepairOf(outcome);
    const repair = why === undefined ? '' : `; ${kitRepairNote(why)}`;
    switch (outcome.kind) {
        case 'installed':
            return `${outcome.previous ?? 'none'} -> ${outcome.version}: current${repair}`;
        case 'pinned':
            return `${outcome.version} kept; current pinned at ${outcome.pinned}${repair}`;
        case 'older':
            return `${outcome.version} kept; current ${outcome.current} is newer${repair}`;
        case 'current':
            return why === undefined ? undefined : `${outcome.version} current${repair}`;
        case 'refused':
            return `refused: ${outcome.why}`;
        case 'skipped':
        case 'busy':
            return undefined;
    }
}
/** The restore log's line for a session start's self-copy that changed, repaired or refused something. */
export function kitSelfInstallLogLine(outcome) {
    const text = kitInstallOutcomeText(outcome);
    return text === undefined ? undefined : `kit: ${text}`;
}
