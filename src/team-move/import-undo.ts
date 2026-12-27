import { dirname, join, relative } from 'node:path';
import type { FileBytes } from '../core/file-bytes.ts';
import type { Files } from '../core/files.ts';
import { isRecord } from '../core/guards.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { parseObject } from '../core/jsonl.ts';
import { isHostMoveKind, type HostMoveKind } from '../ports/host/index.ts';
import { sha256Of } from '../setup/backup.ts';
import { TASK_ID } from '../register/model.ts';
import { isProjectSegment } from './bundle-format.ts';
import { bundlePathProblem } from './bundle-manifest.ts';
import { linkOnPath } from './import-apply.ts';
import { EVENTS_PATH } from './import-checks.ts';
import { IMPORT_RECORD_PATH } from './import-places.ts';
import { IMPORT_RECORD_FORMAT, taskIdsIn } from './import-writes.ts';

/**
 * The undo of a team import (T5476 design, rollback; T6036): it reads the import record a team's folder keeps
 * (`state/imported.json`) and removes each file the record lists whose sha256 still matches what the import wrote,
 * then the record and the folders that leaves empty. A changed file, or anything the import did not write, is listed
 * and kept, and so is the record then, so the undo can run again. The record is a file a session could have written
 * into a team folder made since the guard last listed them (security T6023 C3), so each of its paths is held to
 * a bundle path (`bundlePathProblem`) inside the team's own folder, and a link anywhere from the kit home down to a
 * listed file refuses the whole undo. The AI CLIs' own files the import wrote (T6608, format 2) are held the same
 * way below the folder their host's port names again for each entry, never a path the record spells out, and the
 * undo leaves that folder itself in place: it is the host's, and was there before the import.
 */

/** A file the record lists, as the undo finds it: removed, changed since the import (kept), or gone already. */
export type UndoFileState = 'remove' | 'changed' | 'gone';

export interface UndoFile {
  readonly path: string;
  readonly state: UndoFileState;
}

/** An AI CLI's file the record lists, as the undo finds it below the folder its host's port names. */
export interface UndoHostFile {
  readonly host: string;
  /** The folder the port names; the undo never removes it. */
  readonly folder: string;
  readonly target: string;
  readonly sha256: string;
  readonly state: UndoFileState;
}

/** An AI CLI's file as the import record lists it (format 2). */
export interface RecordedHostFile {
  readonly host: string;
  readonly kind: HostMoveKind;
  readonly project: string | undefined;
  readonly projectFolder: string | undefined;
  /** The file's path below the port's folder, with forward slashes. */
  readonly path: string;
  readonly sha256: string;
}

/** The folder the host's move files port names on this machine for a recorded file, or undefined when it names none. */
export type HostFolderOf = (file: RecordedHostFile) => string | undefined;

/** What the undo would do to one team's folder, or why it is refused. */
export type UndoPlan =
  | {
      readonly kind: 'planned';
      readonly team: string;
      readonly folder: string;
      readonly at: string;
      readonly manifestSha256: string;
      readonly files: readonly UndoFile[];
      /** The AI CLIs' own files the record lists; none in a format 1 record. */
      readonly hostFiles: readonly UndoHostFile[];
      /** Each entry in the folder the record does not list, as its path from the folder: kept. */
      readonly extras: readonly string[];
      /**
       * Each task the team added since the import, in the events file the undo keeps as changed (T6524): empty when it
       * is unchanged or gone; undefined when the record, written before T6524, lists no tasks to tell them apart.
       */
      readonly addedTasks: readonly string[] | undefined;
      /** The sha256 of each file the plan removes, read again right before its removal. */
      readonly sha256s: ReadonlyMap<string, string>;
    }
  | { readonly kind: 'refused'; readonly reason: string };

export interface UndoInput {
  readonly files: Files;
  /** Each listed file is read as bytes, so a binary file the import wrote matches its sha256 too. */
  readonly bytes: FileBytes;
  /** The kit home: no folder from it down to a listed file may be a link. */
  readonly home: string;
  /** The teams folder under the kit home. */
  readonly teamsFolder: string;
  readonly team: string;
  readonly hostFolderOf: HostFolderOf;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** The record format before T6608, which lists no AI CLI file; the undo still reads it. */
const RECORD_FORMAT_TEAMS_ONLY = 1;

interface RecordedFile {
  readonly path: string;
  readonly sha256: string;
}

interface ReadRecord {
  readonly at: string;
  readonly manifestSha256: string;
  readonly files: readonly RecordedFile[];
  readonly hostFiles: readonly RecordedHostFile[];
  /** The task ids the import wrote; undefined in a record written before T6524. */
  readonly tasks: readonly string[] | undefined;
}

function placed(folder: string, path: string): string {
  return join(folder, ...path.split('/'));
}

/** The sha256 of a plain file's bytes, a binary one as well as text, or undefined when it is gone. */
async function shaOf(bytes: FileBytes, path: string): Promise<string | undefined> {
  const read = await bytes.read(path);
  return read === undefined ? undefined : sha256Of(read);
}

/** One listed file, or why it is none: a bundle path other than the record's own, with a sha256. */
function recordedFileOf(entry: unknown): RecordedFile | string {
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
function recordedHostFileOf(entry: unknown): RecordedHostFile | string {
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
function recordedHostFilesOf(format: unknown, value: unknown): RecordedHostFile[] | string {
  if (format === RECORD_FORMAT_TEAMS_ONLY) {
    return [];
  }
  if (!Array.isArray(value)) {
    return 'it has no hostFiles';
  }
  const listed: RecordedHostFile[] = [];
  const seen = new Set<string>();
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
function recordOf(text: string, team: string): ReadRecord | string {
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
  const listed: RecordedFile[] = [];
  const seen = new Set<string>();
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
function recordedTasksOf(value: unknown): string[] | undefined | string {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    return 'its tasks is no list';
  }
  const ids: string[] = [];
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
async function addedTasksOf(files: Files, folder: string, planned: readonly UndoFile[], recorded: readonly string[] | undefined): Promise<string[] | undefined> {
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
async function planHostFiles(files: Files, bytes: FileBytes, recorded: readonly RecordedHostFile[], hostFolderOf: HostFolderOf): Promise<UndoHostFile[] | string> {
  const planned: UndoHostFile[] = [];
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
    } else if ((await files.realPath(target)) === undefined) {
      planned.push({ ...entry, state: 'gone' });
    } else {
      return `${target} is a link or a folder, not the file the import wrote; nothing is removed`;
    }
  }
  return planned;
}

/** Each folder the listed paths sit in, as its path from the team's folder, `state` for the record's own included. */
function foldersOf(paths: readonly string[]): Set<string> {
  const folders = new Set<string>();
  for (const path of [...paths, IMPORT_RECORD_PATH]) {
    const names = path.split('/');
    for (let depth = 1; depth < names.length; depth += 1) {
      folders.add(names.slice(0, depth).join('/'));
    }
  }
  return folders;
}

/** Each entry under the team's folder that is neither a listed file, the record, nor a folder on their way. */
async function extrasIn(files: Files, folder: string, listed: readonly string[]): Promise<string[]> {
  const known = new Set([...listed, IMPORT_RECORD_PATH]);
  const folders = foldersOf(listed);
  const extras: string[] = [];
  const walk = async (from: string): Promise<void> => {
    for (const name of await files.list(from === '' ? folder : placed(folder, from))) {
      const at = from === '' ? name : `${from}/${name}`;
      if (known.has(at)) {
        continue;
      }
      if (folders.has(at)) {
        await walk(at);
      } else {
        extras.push(at);
      }
    }
  };
  await walk('');
  return extras;
}

/** Reads the record and every file it lists; writes nothing. */
export async function planUndo(input: UndoInput): Promise<UndoPlan> {
  const { files, home, team } = input;
  const refused = (reason: string): UndoPlan => ({ kind: 'refused', reason });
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
  const planned: UndoFile[] = [];
  const sha256s = new Map<string, string>();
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
    } else if ((await files.realPath(path)) === undefined) {
      planned.push({ path: listed.path, state: 'gone' });
    } else {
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

/** What the undo did: the files it removed and kept, and whether the team's folder is gone. */
export interface UndoApplied {
  /** Each file removed: a team file by its path from the team's folder, an AI CLI's by its full path. */
  readonly removed: readonly string[];
  /** Each file kept, named as `removed` names them. */
  readonly kept: readonly string[];
  /** Whether no folder is left at the team's place: removed, or gone with the last file in it. */
  readonly folderRemoved: boolean;
}

/**
 * Removes each file the plan marks, each read again right before; the record and the emptied folders go only when
 * nothing was kept.
 */
export async function applyUndo(files: Files, bytes: FileBytes, home: string, plan: Extract<UndoPlan, { kind: 'planned' }>): Promise<UndoApplied> {
  const hosts = await undoHostFiles(files, bytes, plan.hostFiles);
  const removed: string[] = [...hosts.removed];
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
async function undoHostFiles(files: Files, bytes: FileBytes, planned: readonly UndoHostFile[]): Promise<{ removed: string[]; kept: string[] }> {
  const removed: string[] = [];
  const kept = planned.filter((file) => file.state === 'changed').map((file) => file.target);
  const emptied = new Set<string>();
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
