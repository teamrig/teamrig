import { posix, win32 } from 'node:path';
import { sha256Of } from "../setup/backup.js";
import { ABOVE_CONTEXT, ABOVE_RULES, bundleAbovePath, bundleFilePath, bundleHostFilePath } from "./bundle-format.js";
import { textOfBytes } from "./file-text.js";
import { isTokenName, resolveTokens } from "./path-tokens.js";
function pathRules(platform) {
    return platform === 'win32' ? win32 : posix;
}
/**
 * Every bundle entry is a regular file the manifest lists, a team's, an AI CLI's or a team above's; a link, junction
 * or unlisted file refuses the bundle.
 */
function checkEntries(input, refuse) {
    const listed = new Set([
        ...input.manifest.files.map((file) => bundleFilePath(file.team, file.path)),
        ...input.manifest.hostFiles.map((file) => bundleHostFilePath(file.host, file.kind, file.project, file.path)),
        ...input.manifest.above.flatMap((team) => team.files.map((file) => bundleAbovePath(team.name, file.path))),
    ]);
    const entries = new Map();
    for (const entry of input.entries) {
        if (entry.kind === 'link') {
            refuse(entry.path, 'is a link or junction; a bundle holds only plain files');
        }
        else if (entry.kind === 'other') {
            refuse(entry.path, 'is neither a plain file nor a folder');
        }
        else if (!listed.has(entry.path)) {
            refuse(entry.path, 'is not in the manifest; the bundle was changed after its export');
        }
        else {
            entries.set(entry.path, entry);
        }
    }
    return entries;
}
/** Each team's new parent: the owner's `--layout`, else the bundle's when that parent came along, else a root. */
function planTeams(input, refuse) {
    const imported = new Set(input.manifest.teams.map((team) => team.name));
    const here = new Set(input.teamsHere);
    for (const name of input.layout.keys()) {
        if (!imported.has(name)) {
            refuse(`--layout ${name}`, 'names a team the bundle does not hold');
        }
    }
    const parents = new Map();
    for (const team of input.manifest.teams) {
        if (here.has(team.name)) {
            refuse(`team ${team.name}`, 'already exists in this home; remove or rename it first');
        }
        const chosen = input.layout.has(team.name);
        const parent = chosen ? input.layout.get(team.name) : team.parent !== undefined && imported.has(team.parent) ? team.parent : undefined;
        if (chosen && parent !== undefined && !imported.has(parent) && !here.has(parent)) {
            refuse(`--layout ${team.name}`, `puts it under ${parent}, a team neither imported nor in this home`);
        }
        parents.set(team.name, parent);
    }
    for (const name of imported) {
        let at = parents.get(name);
        for (let steps = 0; at !== undefined && imported.has(at) && steps <= imported.size; steps += 1) {
            if (at === name) {
                refuse(`team ${name}`, 'sits under itself in the new layout');
                break;
            }
            at = parents.get(at);
        }
    }
    return input.manifest.teams.map((team) => {
        const parent = parents.get(team.name);
        return { name: team.name, parent, bundleParent: team.parent, madeRoot: parent === undefined && team.parent !== undefined, folder: input.folderOf(team.name) };
    });
}
/** Each token's path here: `--map` first, else this machine's homes, else a team's folder; `project:*` only by map. */
function planTokens(input, refuse) {
    const rules = pathRules(input.platform);
    const carried = new Set(input.manifest.tokens);
    const values = new Map();
    for (const [name, path] of input.map) {
        if (!isTokenName(name)) {
            refuse(`--map ${name}`, 'is no token name (kitHome, userHome, project:<name> or team:<name>)');
        }
        else if (!carried.has(name)) {
            refuse(`--map ${name}`, 'names a token the bundle does not carry');
        }
        else if (!rules.isAbsolute(path)) {
            refuse(`--map ${name}`, `maps to ${path}, which is no absolute path on this machine`);
        }
        else {
            values.set(name, { name, path, from: 'map' });
        }
    }
    const teams = new Set([...input.manifest.teams.map((team) => team.name), ...input.teamsHere]);
    for (const name of carried) {
        if (values.has(name)) {
            continue;
        }
        if (name === 'kitHome' || name === 'userHome') {
            values.set(name, { name, path: name === 'kitHome' ? input.kitHome : input.userHome, from: 'machine' });
        }
        else if (name.startsWith('team:') && teams.has(name.slice('team:'.length))) {
            values.set(name, { name, path: input.folderOf(name.slice('team:'.length)), from: 'team' });
        }
    }
    return [...values.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
/**
 * The bundled file at bundle path `at`, checked against the size and sha256 the manifest records: a binary one as
 * its bytes, a text one with its tokens resolved; or why it cannot be imported: missing, unreadable, changed since
 * the export, or no text where the manifest carries text.
 */
export function resolvedEntry(entries, at, recorded, paths, platform, namings) {
    if (recorded.binary !== true) {
        return resolvedTextEntry(entries, at, recorded, paths, platform, namings);
    }
    const bytes = recordedBytes(entries, at, recorded);
    return 'problem' in bytes ? bytes : { text: undefined, bytes: bytes.bytes, size: recorded.size, sha256: recorded.sha256, unmapped: [], unnamed: [] };
}
/** A bundle entry the manifest carries as text, with its tokens resolved; a file that is no UTF-8 text is a problem. */
export function resolvedTextEntry(entries, at, recorded, paths, platform, namings) {
    const read = recordedBytes(entries, at, recorded);
    if ('problem' in read) {
        return read;
    }
    const text = textOfBytes(read.bytes);
    if (text === undefined) {
        return { problem: 'is no UTF-8 text, but the manifest carries it as text' };
    }
    const resolved = resolveTokens(text, paths, platform, namings);
    const out = Uint8Array.from(Buffer.from(resolved.text, 'utf8'));
    return { text: resolved.text, bytes: out, size: out.length, sha256: sha256Of(out), unmapped: resolved.unmapped, unnamed: resolved.unnamed };
}
/** A bundle entry's bytes, once they match the size and sha256 its manifest line records. */
function recordedBytes(entries, at, recorded) {
    const entry = entries.get(at);
    if (entry === undefined) {
        return { problem: 'is in the manifest but not in the bundle folder' };
    }
    if (entry.bytes === undefined) {
        return { problem: entry.unread === undefined ? 'could not be read' : `could not be read (${entry.unread})` };
    }
    if (entry.bytes.length !== recorded.size || sha256Of(entry.bytes) !== recorded.sha256) {
        return { problem: 'differs from the size or sha256 the manifest records; the bundle was changed after its export' };
    }
    return { bytes: entry.bytes };
}
/**
 * The refusals of what a resolved file left as written, naming the file: a token with no path on this machine, and a
 * folder-form token of an AI CLI that names no folder here.
 */
function leftRefusals(resolved, at) {
    return [
        ...resolved.unmapped.map((name) => ({ subject: `token ${name}`, reason: `has no path on this machine (first in ${at}); give one with --map ${name}=<path>` })),
        ...resolved.unnamed.map((host) => ({
            subject: `folder names of ${host}`,
            reason: `are tokens this teamrig cannot write: ${host} names no folder here (first in ${at}); update teamrig`,
        })),
    ];
}
/** Keeps each refusal of what files left as written once, at the first file that left it. */
export class LeftAsWritten {
    #first = new Map();
    add(resolved, at) {
        for (const refusal of leftRefusals(resolved, at).filter((refusal) => !this.#first.has(refusal.subject))) {
            this.#first.set(refusal.subject, refusal);
        }
    }
    refusals() {
        return [...this.#first.values()];
    }
}
function planFiles(input, entries, paths, left, refuse) {
    const rules = pathRules(input.platform);
    const files = [];
    for (const file of input.manifest.files) {
        const at = bundleFilePath(file.team, file.path);
        const resolved = resolvedEntry(entries, at, file, paths, input.platform, input.namings);
        if ('problem' in resolved) {
            refuse(at, resolved.problem);
            continue;
        }
        left.add(resolved, at);
        const target = rules.join(input.folderOf(file.team), ...file.path.split('/'));
        files.push({ team: file.team, path: file.path, target, text: resolved.text, bytes: resolved.bytes, size: resolved.size, sha256: resolved.sha256 });
    }
    return files;
}
/** Each team above that stayed behind, its files checked and resolved as a team's are. */
function planAbove(input, entries, paths, left, refuse) {
    return input.manifest.above.map((team) => {
        const texts = new Map();
        for (const file of team.files) {
            const at = bundleAbovePath(team.name, file.path);
            const resolved = resolvedTextEntry(entries, at, file, paths, input.platform, input.namings);
            if ('problem' in resolved) {
                refuse(at, resolved.problem);
                continue;
            }
            left.add(resolved, at);
            texts.set(file.path, resolved.text);
        }
        return { name: team.name, parent: team.parent, rules: texts.get(ABOVE_RULES), context: texts.get(ABOVE_CONTEXT) };
    });
}
/** The import's plan: refusals first, so a dry run lists everything that stops it at once. */
export function planImport(input) {
    const refusals = [];
    const refuse = (subject, reason) => {
        refusals.push({ subject, reason });
    };
    const entries = checkEntries(input, refuse);
    const teams = planTeams(input, refuse);
    const tokens = planTokens(input, refuse);
    const paths = new Map(tokens.map((token) => [token.name, token.path]));
    const left = new LeftAsWritten();
    const files = planFiles(input, entries, paths, left, refuse);
    const above = planAbove(input, entries, paths, left, refuse);
    for (const refusal of left.refusals()) {
        refuse(refusal.subject, refusal.reason);
    }
    return { teams, files, above, tokens, refusals, highestId: input.manifest.highestId };
}
