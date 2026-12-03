async function readOne(rules, files, { path, loads }) {
    const text = await files.read(path);
    if (text === undefined) {
        return undefined;
    }
    const read = rules.read(text);
    return read.ok ? { kind: 'deny', path, loads, deny: read.value } : { kind: 'unreadable', path, loads, problem: read.problem };
}
/** The files of one place: the file itself, or each file of the folder the host loads, by name order. */
async function filesOf(place, files) {
    if (place.kind === 'file') {
        return [{ path: place.path, loads: place.loads }];
    }
    const names = [...(await files.list(place.folder))].sort();
    return names.flatMap((name) => {
        const path = place.pathOf(name);
        return path === undefined ? [] : [{ path, loads: place.loads }];
    });
}
/**
 * Each file once, at its first place: a project folder that is the home folder names the person's own settings file
 * again as the project's. A file any of its places always loads counts as always loaded.
 */
function onceEach(found) {
    const byPath = new Map();
    for (const file of found) {
        const seen = byPath.get(file.path);
        if (seen === undefined || (seen.loads !== 'always' && file.loads === 'always')) {
            byPath.set(file.path, seen === undefined ? file : { path: file.path, loads: 'always' });
        }
    }
    return [...byPath.values()];
}
/**
 * The deny rules of each file a session started in `project` reads, in the order the host's places give, each file
 * once. A missing file or folder is left out; it only reads.
 */
export async function readDenyRules(rules, files, userHome, project) {
    const found = onceEach((await Promise.all(rules.places(userHome, project).map((place) => filesOf(place, files)))).flat());
    const read = await Promise.all(found.map((file) => readOne(rules, files, file)));
    return read.filter((settings) => settings !== undefined);
}
/**
 * The secret deny `lines` (the host's lines for the platform) no readable file the host always loads holds, word for
 * word (spaces at either end aside), in their order. A deny rule in any file a session reads applies to it, so the
 * files count as one list; a `trusted-project` file may not load, so its rules count for none. On a host where one
 * unreadable file drops them all (`unreadableDropsAll`), a single unreadable file leaves every line missing.
 */
export function missingDenyLines(read, lines, unreadableDropsAll) {
    if (unreadableDropsAll && read.some((settings) => settings.kind === 'unreadable')) {
        return [...lines];
    }
    const held = new Set(read.flatMap((settings) => (settings.kind === 'deny' && settings.loads === 'always' ? settings.deny.map((rule) => rule.trim()) : [])));
    return lines.filter((line) => !held.has(line));
}
