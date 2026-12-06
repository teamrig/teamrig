import { posix, win32 } from 'node:path';
import { sha256Of } from "../setup/backup.js";
import { bundleFilePath } from "./bundle-format.js";
import { textOfBytes } from "./file-text.js";
import { isTokenName, resolveTokens } from "./path-tokens.js";
function pathRules(platform) {
    return platform === 'win32' ? win32 : posix;
}
/** Every bundle entry is a regular file the manifest lists; a link, junction or unlisted file refuses the bundle. */
function checkEntries(input, refuse) {
    const listed = new Set(input.manifest.files.map((file) => bundleFilePath(file.team, file.path)));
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
function planFiles(input, entries, tokens, refuse) {
    const rules = pathRules(input.platform);
    const paths = new Map(tokens.map((token) => [token.name, token.path]));
    const unmapped = new Map();
    const files = [];
    for (const file of input.manifest.files) {
        const at = bundleFilePath(file.team, file.path);
        const entry = entries.get(at);
        if (entry === undefined) {
            refuse(at, 'is in the manifest but not in the bundle folder');
            continue;
        }
        if (entry.bytes === undefined) {
            refuse(at, 'could not be read');
            continue;
        }
        if (entry.bytes.length !== file.size || sha256Of(entry.bytes) !== file.sha256) {
            refuse(at, 'differs from the size or sha256 the manifest records; the bundle was changed after its export');
            continue;
        }
        const target = rules.join(input.folderOf(file.team), ...file.path.split('/'));
        if (file.binary) {
            files.push({ team: file.team, path: file.path, target, text: undefined, bytes: entry.bytes, size: file.size, sha256: file.sha256 });
            continue;
        }
        const text = textOfBytes(entry.bytes);
        if (text === undefined) {
            refuse(at, 'is no UTF-8 text, but the manifest carries it as text');
            continue;
        }
        const resolved = resolveTokens(text, paths, input.platform);
        for (const name of resolved.unmapped) {
            if (!unmapped.has(name)) {
                unmapped.set(name, at);
            }
        }
        const out = Uint8Array.from(Buffer.from(resolved.text, 'utf8'));
        files.push({ team: file.team, path: file.path, target, text: resolved.text, bytes: out, size: out.length, sha256: sha256Of(out) });
    }
    for (const [name, first] of unmapped) {
        refuse(`token ${name}`, `has no path on this machine (first in ${first}); give one with --map ${name}=<path>`);
    }
    return files;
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
    const files = planFiles(input, entries, tokens, refuse);
    return { teams, files, tokens, refusals, highestId: input.manifest.highestId };
}
