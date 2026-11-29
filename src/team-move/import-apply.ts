import { join } from 'node:path';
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

/** A team the import moves into place: its name, and its folder on this machine. */
export interface ImportTarget {
  readonly team: string;
  readonly folder: string;
}

export interface ImportApplyInput {
  readonly files: Files;
  /** A folder of this import alone, outside the teams folder, which lists each folder there as a team. */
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

/** Creates one staged file and reads it back: undefined when it holds the write's text, else why not. */
async function stageFile(files: Files, folder: string, write: ImportWrite): Promise<string | undefined> {
  const path = placed(folder, write.path);
  if (!(await files.createExclusive(path, write.text))) {
    return `${path} appeared while the import staged it`;
  }
  const text = await files.read(path);
  if (text === undefined || sha256Of(Buffer.from(text, 'utf8')) !== write.sha256) {
    return `${path} changed while the import staged it`;
  }
  return undefined;
}

/** Stages one team's files, its import record last, so a staged folder with a record holds every file it lists. */
async function stageTeam(files: Files, folder: string, writes: TeamImportWrites): Promise<string | undefined> {
  for (const write of [...writes.files, writes.record]) {
    const problem = await stageFile(files, folder, write);
    if (problem !== undefined) {
      return problem;
    }
  }
  return undefined;
}

function stagedOf(staging: string, team: string): string {
  return join(staging, team);
}

/** Stages every team, then moves each into place in the targets' order. */
export async function applyImport(input: ImportApplyInput): Promise<ImportApplied> {
  const { files, staging } = input;
  for (const target of input.targets) {
    const writes = input.writes.find((planned) => planned.team === target.team);
    if (writes === undefined) {
      return { kind: 'stopped', reason: `the import has no writes for team ${target.team}; nothing was moved`, moved: [] };
    }
    const problem = await stageTeam(files, stagedOf(staging, target.team), writes);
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
    try {
      if (!(await files.move(stagedOf(staging, target.team), target.folder))) {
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
