import { dirname, join, relative } from 'node:path';
import { isRecord } from "../core/guards.js";
import { ID_PATTERN } from "../core/ids.js";
import { parseObject } from "../core/jsonl.js";
import { isHostMoveKind } from "../ports/host/index.js";
import { sha256Of } from "../setup/backup.js";
import { TASK_ID } from "../register/model.js";
import { isProjectSegment } from "./bundle-format.js";
import { bundlePathProblem } from "./bundle-manifest.js";
import { linkOnPath } from "./import-apply.js";
import { EVENTS_PATH } from "./import-checks.js";
import { IMPORT_RECORD_PATH } from "./import-places.js";
import { IMPORT_RECORD_FORMAT, taskIdsIn } from "./import-writes.js";
const SHA256 = /^[0-9a-f]{64}$/;
/** The record format before T6608, which lists no AI CLI file; the undo still reads it. */
const RECORD_FORMAT_TEAMS_ONLY = 1;
function placed(folder, path) {
    return join(folder, ...path.split('/'));
}
/** The sha256 of a plain file's bytes, a binary one as well as text, or undefined when it is gone. */
async function shaOf(bytes, path) {
    const read = await bytes.read(path);
    return read === undefined ? undefined : sha256Of(read);
}
/** One listed file, or why it is none: a bundle path other than the record's own, with a sha256. */
function recordedFileOf(entry) {
    if (!isRecord(entry)) {
        return 'a files entry is no object';
    }
    const { path, sha256 } = entry;
    if (typeof path !== 'string' || typeof sha256 !== 'string' || !SHA256.test(sha256)) {
        return 'a files entry has no path and sha256';
    }
    const problem = bundlePathProblem(path);
    if (problem !== undefined) {
        return `the path ${JSON.stringify(path)} ${problem}`;
    }
    if (path.toLowerCase() === IMPORT_RECORD_PATH) {
        return 'it lists itself';
    }
    return { path, sha256 };
}
/** One listed AI CLI file, or why it is none: a host, a kind, a project name if any, a bundle path and a sha256. */
function recordedHostFileOf(entry) {
    if (!isRecord(entry)) {
        return 'a hostFiles entry is no object';
    }
    const { host, kind, project, projectFolder, path, sha256 } = entry;
    if (typeof host !== 'string' || !ID_PATTERN.test(host) || typeof kind !== 'string' || !isHostMoveKind(kind)) {
        return 'a hostFiles entry names no host and kind this teamrig knows';
    }
    if ((project !== undefined && (typeof project !== 'string' || !isProjectSegment(project))) || (projectFolder !== undefined && typeof projectFolder !== 'string')) {
        return 'a hostFiles entry has a project that is no project name, or a project folder that is no path';
    }
    if (typeof path !== 'string' || typeof sha256 !== 'string' || !SHA256.test(sha256)) {
        return 'a hostFiles entry has no path and sha256';
    }
    const problem = bundlePathProblem(path);
    if (problem !== undefined) {
        return `the path ${JSON.stringify(path)} ${problem}`;
    }
    return { host, kind, project, projectFolder, path, sha256 };
}
/** The record's AI CLI files, none for a format 1 record, or why they cannot be read. */
function recordedHostFilesOf(format, value) {
    if (format === RECORD_FORMAT_TEAMS_ONLY) {
        return [];
    }
    if (!Array.isArray(value)) {
        return 'it has no hostFiles';
    }
    const listed = [];
    const seen = new Set();
    for (const entry of value) {
        const file = recordedHostFileOf(entry);
        if (typeof file === 'string') {
            return file;
        }
        const key = [file.host, file.kind, file.project ?? '', file.path.toLowerCase()].join('\n');
        if (seen.has(key)) {
            return `it lists ${file.host}'s ${file.path} twice`;
        }
        seen.add(key);
        listed.push(file);
    }
    return listed;
}
/** The record's fields, checked, or why it cannot be read as this teamrig wrote it for `team`. */
function recordOf(text, team) {
    const record = parseObject(text);
    if (record === undefined) {
        return 'it is no JSON object';
    }
    if (record['format'] !== IMPORT_RECORD_FORMAT && record['format'] !== RECORD_FORMAT_TEAMS_ONLY) {
        return `its format is not ${RECORD_FORMAT_TEAMS_ONLY} or ${IMPORT_RECORD_FORMAT}, the ones this teamrig reads`;
    }
    if (record['team'] !== team) {
        return `it names another team than ${team}`;
    }
    const { at, manifestSha256, files } = record;
    if (typeof at !== 'string' || typeof manifestSha256 !== 'string' || !Array.isArray(files)) {
        return 'it has no at, manifestSha256 and files';
    }
    const listed = [];
    const seen = new Set();
    for (const entry of files) {
        const file = recordedFileOf(entry);
        if (typeof file === 'string') {
            return file;
        }
        // Folded, so two spellings of one file on a case-folding disk are not two removals.
        if (seen.has(file.path.toLowerCase())) {
            return `it lists ${file.path} twice`;
        }
        seen.add(file.path.toLowerCase());
        listed.push(file);
    }
    const hostFiles = recordedHostFilesOf(record['format'], record['hostFiles']);
    if (typeof hostFiles === 'string') {
        return hostFiles;
    }
    const tasks = recordedTasksOf(record['tasks']);
    if (typeof tasks === 'string') {
        return tasks;
    }
    return { at, manifestSha256, files: listed, hostFiles, tasks };
}
/** The task ids the record lists, undefined when it lists none (written before T6524), or why they cannot be read. */
function recordedTasksOf(value) {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        return 'its tasks is no list';
    }
    const ids = [];
    for (const id of value) {
        if (typeof id !== 'string' || !TASK_ID.test(id)) {
            return 'a tasks entry is no task id';
        }
        ids.push(id);
    }
    return ids;
}
/**
 * The tasks the team added since the import, in the events file the plan keeps as changed: each id it names now that
 * the record does not. Undefined when the record lists no tasks; empty when the file is not changed.
 */
async function addedTasksOf(files, folder, planned, recorded) {
    if (!planned.some((file) => file.path === EVENTS_PATH && file.state === 'changed')) {
        return [];
    }
    if (recorded === undefined) {
        return undefined;
    }
    const imported = new Set(recorded);
    return taskIdsIn((await files.read(placed(folder, EVENTS_PATH))) ?? '').filter((id) => !imported.has(id));
}
/** Each listed AI CLI file as it stands now, or why the undo is refused: a folder the port no longer names, or a link. */
async function planHostFiles(files, bytes, recorded, hostFolderOf) {
    const planned = [];
    for (const file of recorded) {
        const folder = hostFolderOf(file);
        if (folder === undefined) {
            return `${file.host} names no ${file.kind} folder${file.project === undefined ? '' : ` of project ${file.project}`} on this machine, so ${file.path} cannot be found`;
        }
        const target = join(folder, ...file.path.split('/'));
        const linked = await linkOnPath(files, folder, dirname(target));
        if (linked !== undefined && (await files.realPath(dirname(target))) !== undefined) {
            return `${linked} is a link, so ${target} may lie outside ${folder}; nothing is removed`;
        }
        const entry = { host: file.host, folder, target, sha256: file.sha256 };
        if (await files.isPlainFile(target)) {
            planned.push({ ...entry, state: (await shaOf(bytes, target)) === file.sha256 ? 'remove' : 'changed' });
        }
        else if ((await files.realPath(target)) === undefined) {
            planned.push({ ...entry, state: 'gone' });
        }
        else {
            return `${target} is a link or a folder, not the file the import wrote; nothing is removed`;
        }
    }
    return planned;
}
/** Each folder the listed paths sit in, as its path from the team's folder, `state` for the record's own included. */
function foldersOf(paths) {
    const folders = new Set();
    for (const path of [...paths, IMPORT_RECORD_PATH]) {
        const names = path.split('/');
        for (let depth = 1; depth < names.length; depth += 1) {
            folders.add(names.slice(0, depth).join('/'));
        }
    }
    return folders;
}
/** Each entry under the team's folder that is neither a listed file, the record, nor a folder on their way. */
async function extrasIn(files, folder, listed) {
    const known = new Set([...listed, IMPORT_RECORD_PATH]);
    const folders = foldersOf(listed);
    const extras = [];
    const walk = async (from) => {
        for (const name of await files.list(from === '' ? folder : placed(folder, from))) {
            const at = from === '' ? name : `${from}/${name}`;
            if (known.has(at)) {
                continue;
            }
            if (folders.has(at)) {
                await walk(at);
            }
            else {
                extras.push(at);
            }
        }
    };
    await walk('');
    return extras;
}
/** Reads the record and every file it lists; writes nothing. */
export async function planUndo(input) {
    const { files, home, team } = input;
    const refused = (reason) => ({ kind: 'refused', reason });
    if (!ID_PATTERN.test(team)) {
        return refused(`"${team}" is no team name`);
    }
    const folder = join(input.teamsFolder, team);
    const recordPath = placed(folder, IMPORT_RECORD_PATH);
    const noRecord = refused(`team ${team} has no import record at ${recordPath}: it was not imported here, or its undo ran`);
    if ((await files.realPath(recordPath)) === undefined) {
        return noRecord;
    }
    const linked = await linkOnPath(files, home, dirname(recordPath));
    if (linked !== undefined) {
        return refused(`${linked} is a link or is missing, so ${recordPath} is no import record of this kit home`);
    }
    const text = (await files.isPlainFile(recordPath)) ? await files.read(recordPath) : undefined;
    if (text === undefined) {
        return noRecord;
    }
    const record = recordOf(text, team);
    if (typeof record === 'string') {
        return refused(`${recordPath} is no import record this teamrig can undo: ${record}`);
    }
    const planned = [];
    const sha256s = new Map();
    for (const listed of record.files) {
        const path = placed(folder, listed.path);
        const linkedFolder = await linkOnPath(files, home, dirname(path));
        if (linkedFolder !== undefined && (await files.realPath(dirname(path))) !== undefined) {
            return refused(`${linkedFolder} is a link, so ${listed.path} may lie outside team ${team}'s folder; nothing is removed`);
        }
        if (await files.isPlainFile(path)) {
            const matches = (await shaOf(input.bytes, path)) === listed.sha256;
            planned.push({ path: listed.path, state: matches ? 'remove' : 'changed' });
            if (matches) {
                sha256s.set(listed.path, listed.sha256);
            }
        }
        else if ((await files.realPath(path)) === undefined) {
            planned.push({ path: listed.path, state: 'gone' });
        }
        else {
            return refused(`${path} is a link or a folder, not the file the import wrote; nothing is removed`);
        }
    }
    const hostFiles = await planHostFiles(files, input.bytes, record.hostFiles, input.hostFolderOf);
    if (typeof hostFiles === 'string') {
        return refused(hostFiles);
    }
    const extras = await extrasIn(files, folder, record.files.map((file) => file.path));
    const addedTasks = await addedTasksOf(files, folder, planned, record.tasks);
    return { kind: 'planned', team, folder, at: record.at, manifestSha256: record.manifestSha256, files: planned, hostFiles, extras, addedTasks, sha256s };
}
/**
 * Removes each file the plan marks, each read again right before; the record and the emptied folders go only when
 * nothing was kept.
 */
export async function applyUndo(files, bytes, home, plan) {
    const hosts = await undoHostFiles(files, bytes, plan.hostFiles);
    const removed = [...hosts.removed];
    const kept = [...hosts.kept, ...plan.files.filter((file) => file.state === 'changed').map((file) => file.path), ...plan.extras];
    for (const file of plan.files.filter((planned) => planned.state === 'remove')) {
        const path = placed(plan.folder, file.path);
        const sha = (await linkOnPath(files, home, dirname(path))) === undefined && (await files.isPlainFile(path)) ? await shaOf(bytes, path) : undefined;
        if (sha === undefined || sha !== plan.sha256s.get(file.path)) {
            kept.push(file.path);
            continue;
        }
        await files.remove(path);
        removed.push(file.path);
    }
    if (kept.length > 0) {
        return { removed, kept, folderRemoved: false };
    }
    await files.remove(placed(plan.folder, IMPORT_RECORD_PATH));
    // Deepest first, so each folder is empty by the time its turn comes.
    const folders = [...foldersOf(plan.files.map((file) => file.path))].sort((a, b) => b.split('/').length - a.split('/').length);
    for (const folder of folders) {
        await files.removeFolder(placed(plan.folder, folder));
    }
    await files.removeFolder(plan.folder);
    return { removed, kept, folderRemoved: (await files.realPath(plan.folder)) === undefined };
}
/**
 * Removes each AI CLI file the plan marks, read again right before, then each folder below the port's folder that
 * the removal left empty, deepest first; the port's folder stays.
 */
async function undoHostFiles(files, bytes, planned) {
    const removed = [];
    const kept = planned.filter((file) => file.state === 'changed').map((file) => file.target);
    const emptied = new Set();
    for (const file of planned.filter((entry) => entry.state === 'remove')) {
        const linked = await linkOnPath(files, file.folder, dirname(file.target));
        const sha = linked === undefined && (await files.isPlainFile(file.target)) ? await shaOf(bytes, file.target) : undefined;
        if (sha !== file.sha256) {
            kept.push(file.target);
            continue;
        }
        await files.remove(file.target);
        removed.push(file.target);
        for (let folder = dirname(file.target); relative(file.folder, folder) !== '' && !relative(file.folder, folder).startsWith('..'); folder = dirname(folder)) {
            emptied.add(folder);
        }
    }
    for (const folder of [...emptied].sort((a, b) => b.length - a.length)) {
        await files.removeFolder(folder);
    }
    return { removed, kept };
}
