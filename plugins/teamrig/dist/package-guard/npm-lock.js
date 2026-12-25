import { isRecord, stringField } from "../core/guards.js";
/** The packages an npm lockfile installs, read from its text alone. */
const MODULES = 'node_modules/';
/**
 * Every installed copy the lockfile's text names, optional ones and a workspace's own included; undefined when the
 * text is no lockfile or lists no `packages` (lockfile version 1). The root, a workspace folder and a link to one
 * are the project's own code, not installed copies.
 */
export function lockedPackagesOf(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    const packages = isRecord(parsed) ? parsed['packages'] : undefined;
    if (!isRecord(packages)) {
        return undefined;
    }
    return Object.entries(packages).flatMap(([path, entry]) => {
        const at = path.lastIndexOf(MODULES);
        if (at === -1 || !isRecord(entry) || entry['link'] === true) {
            return [];
        }
        return [{ path, name: stringField(entry, 'name') ?? path.slice(at + MODULES.length), version: stringField(entry, 'version'), entry }];
    });
}
