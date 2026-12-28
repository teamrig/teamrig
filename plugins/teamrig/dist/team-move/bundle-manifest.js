import { isNonNegativeInteger, isRecord, isStringArray, stringField } from "../core/guards.js";
import { ID_PATTERN, ID_RULE } from "../core/ids.js";
import { HOST_MOVE_KINDS, isHostMoveKind } from "../ports/host/move-files.js";
import { ABOVE_CONTEXT, ABOVE_RULES, BUNDLE_MANIFEST, bundleAboveFolder, bundleHostFolder, isProjectSegment, WRITER_FIELD, } from "./bundle-format.js";
import { isTokenName } from "./path-tokens.js";
/** A Windows device name, which a file name opens as the device whatever its extension or trailing spaces. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])\s*(?:\..*)?$/i;
/** A character Windows refuses in a file name: the control characters and `<>"|?*`. */
const REFUSED_CHARACTER = /[\u0000-\u001f<>"|?*]/;
const SHA256 = /^[0-9a-f]{64}$/;
/**
 * Why a manifest file path cannot be written under a team's folder, or undefined when it can. A bundle path is
 * relative with forward slashes, as export writes it; a backslash, an absolute path, a drive letter or alternate data
 * stream (`:`), a `.` or `..` segment, an empty segment, a name Windows trims (a trailing dot or space), a Windows
 * device name and a character Windows refuses are each refused on every platform, so one bundle reads the same on any
 * machine.
 */
export function bundlePathProblem(path) {
    if (path === '') {
        return 'is empty';
    }
    if (path.includes('\\')) {
        return 'holds a backslash; a bundle path uses forward slashes';
    }
    if (path.startsWith('/')) {
        return 'is absolute';
    }
    if (path.includes(':')) {
        return 'holds a colon (a drive letter or an alternate data stream)';
    }
    if (REFUSED_CHARACTER.test(path)) {
        return 'holds a character Windows refuses in a file name';
    }
    for (const segment of path.split('/')) {
        if (segment === '') {
            return 'has an empty segment';
        }
        if (segment === '.' || segment === '..') {
            return `holds a ${segment} segment`;
        }
        if (/[. ]$/.test(segment)) {
            return `has the name "${segment}", which ends in a dot or a space Windows drops`;
        }
        if (DEVICE_NAME.test(segment)) {
            return `has the name "${segment}", a Windows device name`;
        }
    }
    return undefined;
}
function ok(value) {
    return { ok: true, value };
}
function fail(problem) {
    return { ok: false, problem };
}
function teamsOf(value) {
    if (!Array.isArray(value) || value.length === 0) {
        return fail('"teams" is no list of teams');
    }
    const teams = [];
    for (const entry of value) {
        const name = isRecord(entry) ? stringField(entry, 'name') : undefined;
        if (!isRecord(entry) || name === undefined || !ID_PATTERN.test(name)) {
            return fail(`"teams" holds an entry with no team id (${ID_RULE})`);
        }
        const parent = entry['parent'];
        if (parent !== undefined && (typeof parent !== 'string' || !ID_PATTERN.test(parent))) {
            return fail(`team ${name}'s "parent" is no team id (${ID_RULE})`);
        }
        if (teams.some((team) => team.name === name)) {
            return fail(`"teams" names team ${name} twice`);
        }
        teams.push({ name, parent });
    }
    return ok(teams);
}
function fileOf(entry, teams) {
    if (!isRecord(entry)) {
        return fail('"files" holds an entry that is no object');
    }
    const team = stringField(entry, 'team');
    const path = stringField(entry, 'path');
    const size = entry['size'];
    const sha256 = stringField(entry, 'sha256');
    if (team === undefined || !teams.some((held) => held.name === team)) {
        return fail(`"files" holds ${path ?? 'a file'} of ${team ?? 'no team'}, which "teams" does not name`);
    }
    if (path === undefined) {
        return fail(`"files" holds a file of team ${team} with no path`);
    }
    const problem = bundlePathProblem(path);
    if (problem !== undefined) {
        return fail(`file ${JSON.stringify(path)} of team ${team} ${problem}`);
    }
    if (!isNonNegativeInteger(size) || sha256 === undefined || !SHA256.test(sha256)) {
        return fail(`file ${path} of team ${team} has no size or sha256`);
    }
    const binary = entry['binary'] ?? false;
    if (typeof binary !== 'boolean') {
        return fail(`file ${path} of team ${team} has a "binary" that is neither true nor false`);
    }
    return ok({ team, path, size, sha256, binary });
}
/**
 * The key two paths under one place share when one file system reads them as one file: Windows and macOS read two
 * paths that differ only by case as one file, and macOS also two that differ only by Unicode form (an é as one code
 * point or as e and an accent), so the second would overwrite the first.
 */
function clashKey(place, path) {
    return `${place}/${path.normalize('NFC').toLowerCase()}`;
}
function filesOf(value, teams) {
    if (!Array.isArray(value)) {
        return fail('"files" is no list of files');
    }
    const files = [];
    const keys = new Map();
    for (const entry of value) {
        const file = fileOf(entry, teams);
        if (!file.ok) {
            return file;
        }
        const key = clashKey(file.value.team, file.value.path);
        const held = keys.get(key);
        if (held !== undefined) {
            return fail(`file ${file.value.path} of team ${file.value.team} clashes with ${held}, which differs only by case or Unicode form`);
        }
        keys.set(key, file.value.path);
        files.push(file.value);
    }
    return ok(files);
}
function hostFileOf(entry) {
    if (!isRecord(entry)) {
        return fail('"hostFiles" holds an entry that is no object');
    }
    const host = stringField(entry, 'host');
    const kind = stringField(entry, 'kind');
    const project = entry['project'];
    const path = stringField(entry, 'path');
    const size = entry['size'];
    const sha256 = stringField(entry, 'sha256');
    if (host === undefined || !ID_PATTERN.test(host)) {
        return fail(`"hostFiles" holds ${path ?? 'a file'} with no AI CLI id (${ID_RULE})`);
    }
    if (kind === undefined || !isHostMoveKind(kind)) {
        return fail(`"hostFiles" holds ${path ?? 'a file'} of ${host} with no kind this teamrig knows (${HOST_MOVE_KINDS.join(', ')})`);
    }
    if (project !== undefined && (typeof project !== 'string' || !isProjectSegment(project))) {
        return fail(`"hostFiles" holds ${path ?? 'a file'} of ${host} whose "project" is no plain folder name`);
    }
    const place = bundleHostFolder(host, kind, project);
    if (path === undefined) {
        return fail(`"hostFiles" holds a file of ${place} with no path`);
    }
    const problem = bundlePathProblem(path);
    if (problem !== undefined) {
        return fail(`file ${JSON.stringify(path)} of ${place} ${problem}`);
    }
    if (!isNonNegativeInteger(size) || sha256 === undefined || !SHA256.test(sha256)) {
        return fail(`file ${path} of ${place} has no size or sha256`);
    }
    return ok({ host, kind, project, path, size, sha256 });
}
/** The manifest's AI CLI files: none when the field is absent, as in a format-1 or format-2 bundle. */
function hostFilesOf(value) {
    if (value === undefined) {
        return ok([]);
    }
    if (!Array.isArray(value)) {
        return fail('"hostFiles" is no list of files');
    }
    const files = [];
    const keys = new Map();
    for (const entry of value) {
        const file = hostFileOf(entry);
        if (!file.ok) {
            return file;
        }
        const place = bundleHostFolder(file.value.host, file.value.kind, file.value.project);
        const key = clashKey(place, file.value.path);
        const held = keys.get(key);
        if (held !== undefined) {
            return fail(`file ${file.value.path} of ${place} clashes with ${held}, which differs only by case or Unicode form`);
        }
        keys.set(key, file.value.path);
        files.push(file.value);
    }
    return ok(files);
}
function aboveFilesOf(value, place) {
    if (!Array.isArray(value)) {
        return fail(`"above" holds ${place} with no list of files`);
    }
    const files = [];
    for (const entry of value) {
        const path = isRecord(entry) ? stringField(entry, 'path') : undefined;
        if (!isRecord(entry) || (path !== ABOVE_RULES && path !== ABOVE_CONTEXT)) {
            return fail(`"above" holds a file of ${place} that is neither ${ABOVE_RULES} nor ${ABOVE_CONTEXT}`);
        }
        if (files.some((file) => file.path === path)) {
            return fail(`"above" names file ${path} of ${place} twice`);
        }
        const size = entry['size'];
        const sha256 = stringField(entry, 'sha256');
        if (!isNonNegativeInteger(size) || sha256 === undefined || !SHA256.test(sha256)) {
            return fail(`file ${path} of ${place} has no size or sha256`);
        }
        files.push({ path, size, sha256 });
    }
    return ok(files);
}
/** The manifest's teams above that stay behind: none when the field is absent, as in a bundle before format 5. */
function aboveOf(value, teams) {
    if (value === undefined) {
        return ok([]);
    }
    if (!Array.isArray(value)) {
        return fail('"above" is no list of teams');
    }
    const above = [];
    for (const entry of value) {
        const name = isRecord(entry) ? stringField(entry, 'name') : undefined;
        if (!isRecord(entry) || name === undefined || !ID_PATTERN.test(name)) {
            return fail(`"above" holds an entry with no team id (${ID_RULE})`);
        }
        const parent = entry['parent'];
        if (parent !== undefined && (typeof parent !== 'string' || !ID_PATTERN.test(parent))) {
            return fail(`"above" holds team ${name}, whose "parent" is no team id (${ID_RULE})`);
        }
        if (teams.some((team) => team.name === name)) {
            return fail(`"above" names team ${name}, which "teams" holds`);
        }
        if (above.some((team) => team.name === name)) {
            return fail(`"above" names team ${name} twice`);
        }
        const files = aboveFilesOf(entry['files'], bundleAboveFolder(name));
        if (!files.ok) {
            return files;
        }
        above.push({ name, parent, files: files.value });
    }
    return ok(above);
}
/**
 * The manifest `readManifest` read, checked field by field: a field missing or of the wrong shape refuses the
 * bundle and names the field, as does any file path `bundlePathProblem` refuses.
 */
export function parseBundleManifest(format, manifest) {
    const refused = (problem) => fail(`${BUNDLE_MANIFEST}: ${problem}`);
    const teams = teamsOf(manifest['teams']);
    if (!teams.ok) {
        return refused(teams.problem);
    }
    const highestId = manifest['highestId'];
    if (!isNonNegativeInteger(highestId)) {
        return refused('"highestId" is no task number');
    }
    const tokens = manifest['tokens'];
    if (!isStringArray(tokens) || !tokens.every(isTokenName)) {
        return refused('"tokens" is no list of token names');
    }
    const files = filesOf(manifest['files'], teams.value);
    if (!files.ok) {
        return refused(files.problem);
    }
    const hostFiles = hostFilesOf(manifest['hostFiles']);
    if (!hostFiles.ok) {
        return refused(hostFiles.problem);
    }
    const above = aboveOf(manifest['above'], teams.value);
    if (!above.ok) {
        return refused(above.problem);
    }
    const writer = stringField(manifest, WRITER_FIELD);
    return ok({
        format,
        writer,
        teams: teams.value,
        highestId,
        tokens: [...tokens],
        files: files.value,
        hostFiles: hostFiles.value,
        above: above.value,
    });
}
