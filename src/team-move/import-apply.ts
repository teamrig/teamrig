import { join, relative } from 'node:path';
import type { FileBytes } from '../core/file-bytes.ts';
import type { Files } from '../core/files.ts';
import { sha256Of } from '../setup/backup.ts';
import type { ImportWrite, TeamImportWrites } from './import-writes.ts';

/**
 * The write of a team import (T5476 design, section 2; T5950 slice I2): every team's files go into a staging folder
 * first, each created only where nothing is and read back against its sha256, the import record last; only then is
 * each staged team folder moved into its place, a move that never replaces a folder already there. A crash or a
 * refusal while staging leaves the teams folder as it was; one between moves leaves whole teams only, each with the
 * import record an undo reads.
 */

/**
 * The folder under the kit home where an import stages its teams before it moves them into place: outside the teams
 * folder, which reads each folder in it as a team. The install guard refuses a session's write in it.
 */
export const STAGING_FOLDER = 'import-staging';

/** A team the import moves into place: its name, and its folder on this machine. */
export interface ImportTarget {
  readonly team: string;
  readonly folder: string;
}

export interface ImportApplyInput {
  readonly files: Files;
  /** Each staged file is written and read back byte for byte, a binary one as well as text. */
  readonly bytes: FileBytes;
  /** The kit home, which holds the staging folder: no folder from it down to a staged team's may be a link. */
  readonly home: string;
  /** A folder of this import alone under the kit home, outside the teams folder, which lists each folder there as a team. */
  readonly staging: string;
  readonly targets: readonly ImportTarget[];
  readonly writes: readonly TeamImportWrites[];
}

/** What the write did: every team moved into place, or where it stopped, the teams moved before it named. */
export type ImportApplied =
  | { readonly kind: 'written'; readonly teams: readonly string[] }
  | { readonly kind: 'stopped'; readonly reason: string; readonly moved: readonly string[] };

function placed(folder: string, path: string): string {
  return join(folder, ...path.split('/'));
}

/** Whether the file at `path` holds exactly the bytes whose sha256 is `sha256`. */
async function holds(bytes: FileBytes, path: string, sha256: string): Promise<boolean> {
  const read = await bytes.read(path);
  return read !== undefined && sha256Of(read) === sha256;
}

/** Creates one staged file and reads it back: undefined when it holds the write's bytes, else why not. */
async function stageFile(bytes: FileBytes, folder: string, write: ImportWrite): Promise<string | undefined> {
  const path = placed(folder, write.path);
  if (!(await bytes.createExclusive(path, write.bytes))) {
    return `${path} appeared while the import staged it`;
  }
  if (!(await holds(bytes, path, write.sha256))) {
    return `${path} changed while the import staged it`;
  }
  return undefined;
}

/** Stages one team's files, its import record last, so a staged folder with a record holds every file it lists. */
async function stageTeam(bytes: FileBytes, folder: string, writes: TeamImportWrites): Promise<string | undefined> {
  for (const write of [...writes.files, writes.record]) {
    const problem = await stageFile(bytes, folder, write);
    if (problem !== undefined) {
      return problem;
    }
  }
  return undefined;
}

function stagedOf(staging: string, team: string): string {
  return join(staging, team);
}

/** Whether `real`, a resolved path, is `parentReal` with one more name, as the OS joins it: no link took that step. */
function isStepOf(real: string, parentReal: string, name: string): boolean {
  const rest = real.slice(parentReal.length);
  // A drive or file-system root already ends with its separator.
  const joined = /[\\/]$/.test(parentReal) ? rest === name : rest === `/${name}` || rest === `\\${name}`;
  return real.startsWith(parentReal) && joined;
}

/**
 * The first folder from below `home` down to `folder` that is a link (a symlink or a junction) or is missing, else
 * undefined (T6023 C1): a link planted there would send the staged files, or the folder moved into the teams
 * folder, somewhere the import never checked. The kit home itself is the user's to place, so it may be one.
 */
export async function linkOnPath(files: Files, home: string, folder: string): Promise<string | undefined> {
  return walkPath(files, home, folder, 'refuse');
}

/**
 * The first folder from below `home` down to `folder` that is a link, before any folder is made there (T6023 N1): a
 * missing step ends the walk, as the import makes it and all below it, so no folder is ever made through a link.
 */
export async function linkAbove(files: Files, home: string, folder: string): Promise<string | undefined> {
  return walkPath(files, home, folder, 'stop');
}

/** `linkOnPath`'s walk: a missing step is returned (`refuse`) or ends the walk with no link found (`stop`). */
async function walkPath(files: Files, home: string, folder: string, missing: 'refuse' | 'stop'): Promise<string | undefined> {
  let parentReal = await files.realPath(home);
  if (parentReal === undefined) {
    return missing === 'refuse' ? home : undefined;
  }
  let path = home;
  for (const name of relative(home, folder).split(/[\\/]+/).filter((part) => part !== '')) {
    path = join(path, name);
    const real = await files.realPath(path);
    if (real === undefined) {
      return missing === 'refuse' ? path : undefined;
    }
    if (!isStepOf(real, parentReal, name)) {
      return path;
    }
    parentReal = real;
  }
  return undefined;
}

/** Why a staged team's files no longer hold what the import wrote, read again right before its move; else undefined. */
async function changedSince(bytes: FileBytes, folder: string, writes: TeamImportWrites): Promise<string | undefined> {
  for (const write of [...writes.files, writes.record]) {
    const path = placed(folder, write.path);
    if (!(await holds(bytes, path, write.sha256))) {
      return `${path} changed after the import staged it`;
    }
  }
  return undefined;
}

/** Each folder a team's writes sit in, as its path from the team's folder with `/` between names. */
function foldersOf(paths: readonly string[]): Set<string> {
  const folders = new Set<string>();
  for (const path of paths) {
    const names = path.split('/');
    for (let depth = 1; depth < names.length; depth += 1) {
      folders.add(names.slice(0, depth).join('/'));
    }
  }
  return folders;
}

/**
 * The first entry in a staged team's folder that is none of the files the import wrote, nor a plain folder on their
 * way, else undefined (T6023 N2): a file or link added there since staging would otherwise move into the teams folder
 * with it, unread.
 */
async function strayIn(files: Files, folder: string, writes: TeamImportWrites): Promise<string | undefined> {
  const written = [...writes.files, writes.record].map((write) => write.path);
  const expected = new Set(written);
  const folders = foldersOf(written);
  const walk = async (from: string, path: string, real: string): Promise<string | undefined> => {
    for (const name of await files.list(path)) {
      const at = from === '' ? name : `${from}/${name}`;
      const entry = join(path, name);
      if (expected.has(at) && (await files.isPlainFile(entry))) {
        continue;
      }
      const entryReal = folders.has(at) ? await files.realPath(entry) : undefined;
      if (entryReal === undefined || !isStepOf(entryReal, real, name)) {
        return entry;
      }
      const stray = await walk(at, entry, entryReal);
      if (stray !== undefined) {
        return stray;
      }
    }
    return undefined;
  };
  const real = await files.realPath(folder);
  return real === undefined ? folder : walk('', folder, real);
}

/** Stages every team, then moves each into place in the targets' order. */
export async function applyImport(input: ImportApplyInput): Promise<ImportApplied> {
  const { files, home, staging } = input;
  const outside = (linked: string): ImportApplied => ({
    kind: 'stopped',
    reason: `${linked} is a link or is missing, so the import would stage outside the kit home; nothing was written`,
    moved: [],
  });
  const linkedAbove = await linkAbove(files, home, staging);
  if (linkedAbove !== undefined) {
    return outside(linkedAbove);
  }
  await files.makeFolder(staging);
  // Checked again once made: a link planted between the two checks is refused before anything is staged.
  const linked = await linkOnPath(files, home, staging);
  if (linked !== undefined) {
    return outside(linked);
  }
  for (const target of input.targets) {
    const writes = input.writes.find((planned) => planned.team === target.team);
    if (writes === undefined) {
      return { kind: 'stopped', reason: `the import has no writes for team ${target.team}; nothing was moved`, moved: [] };
    }
    const problem = await stageTeam(input.bytes, stagedOf(staging, target.team), writes);
    if (problem !== undefined) {
      return { kind: 'stopped', reason: `${problem}; nothing was moved into the teams folder, what was staged stays in ${staging}`, moved: [] };
    }
  }
  const moved: string[] = [];
  for (const target of input.targets) {
    const stopped = (why: string): ImportApplied => ({
      kind: 'stopped',
      reason: `${why}; ${moved.length === 0 ? 'no team was' : `${moved.join(', ')} ${moved.length === 1 ? 'was' : 'were'}`} moved, the rest stays staged in ${staging}`,
      moved,
    });
    const staged = stagedOf(staging, target.team);
    const moving = input.writes.find((planned) => planned.team === target.team);
    const linkedTeam = await linkOnPath(files, home, staged);
    if (linkedTeam !== undefined) {
      return stopped(`${linkedTeam} is a link or is missing, so team ${target.team} is not the folder the import staged`);
    }
    const changed = moving === undefined ? `the import has no writes for team ${target.team}` : await changedSince(input.bytes, staged, moving);
    if (changed !== undefined) {
      return stopped(changed);
    }
    const stray = moving === undefined ? undefined : await strayIn(files, staged, moving);
    if (stray !== undefined) {
      return stopped(`${stray} is no file the import staged`);
    }
    try {
      if (!(await files.move(staged, target.folder))) {
        return stopped(`the staged folder of team ${target.team} went missing before its move`);
      }
    } catch (error) {
      // Most often a folder that appeared there since the dry run: a move never replaces one.
      return stopped(`team ${target.team} could not move into ${target.folder}: ${error instanceof Error ? error.message : String(error)}`);
    }
    moved.push(target.team);
  }
  return { kind: 'written', teams: moved };
}
