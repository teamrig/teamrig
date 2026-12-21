import { posix, win32 } from 'node:path';
/** Counts inserted, unchanged, changed, and removed handlers between two keyed maps of JSON-encoded handlers. */
export function userHooksCounts(before, after) {
    let inserted = 0;
    let unchanged = 0;
    let changed = 0;
    for (const [key, handler] of after) {
        const old = before.get(key);
        if (old === undefined)
            inserted += 1;
        else if (old === handler)
            unchanged += 1;
        else
            changed += 1;
    }
    const removed = [...before.keys()].filter((key) => !after.has(key)).length;
    return { inserted, unchanged, changed, removed };
}
/** Formats a skipped handler for `setup hooks` output. */
export function skippedUserHookLine(skipped) {
    const where = skipped.matcher === undefined ? skipped.event : `${skipped.event} (${skipped.matcher})`;
    return `${where}: ${skipped.words.join(' ')}: ${skipped.reason}`;
}
/** A path's last part, by either separator: a Windows line names the launcher with backslashes. */
function lastPart(path) {
    return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}
/** A merge takes every kit home's lines and the plugin-folder form: one teamrig writes the person's file. */
export function takenByMerge(launcher) {
    return { launcher, runs: (script) => lastPart(script) === lastPart(launcher.path), folderForm: true };
}
/** A removal takes only the lines running this launcher, its path compared with platform normalization. */
export function takenByRemoval(launcher, platform) {
    const key = platform === 'win32' ? (at) => win32.normalize(at).toLowerCase() : (at) => posix.normalize(at);
    const own = key(launcher.path);
    return { launcher, runs: (script) => key(script) === own, folderForm: false };
}
/**
 * The entry and the CLI's words of a hook command's words past `node`:
 * `<launcher> <entry flag> <entry> <event flag> <event> <words>` in the launcher form, or
 * `<folder>/<entry script> <words>` in the plugin-folder form (either slash normalized); undefined for any other.
 */
export function teamrigLine(words, taken) {
    const { launcher } = taken;
    const [script, ...after] = words;
    if (script === undefined)
        return undefined;
    if (lastPart(script) === lastPart(launcher.path)) {
        const [entryFlag, entry, eventFlag, event, ...rest] = after;
        const known = entry !== undefined && [...launcher.entries.values()].includes(entry);
        const ours = entryFlag === launcher.entryFlag && eventFlag === launcher.eventFlag && event !== undefined && known;
        return ours && taken.runs(script) ? { entry, rest } : undefined;
    }
    if (!taken.folderForm)
        return undefined;
    const normalized = script.replaceAll('\\', '/');
    const below = [...launcher.entries].find(([path]) => normalized.endsWith(`/${path}`));
    return below === undefined ? undefined : { entry: below[1], rest: after };
}
