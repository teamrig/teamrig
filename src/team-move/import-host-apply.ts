import { dirname } from 'node:path';
import type { Files } from '../core/files.ts';
import { sha256Of } from '../setup/backup.ts';
import { linkAbove, linkOnPath } from './import-apply.ts';
import type { PlannedHostImport } from './import-host-plan.ts';

/**
 * The write of the AI CLIs' own files a team import carries (T6608), once every team is in place: each file goes
 * below the folder its host's move files port named, created only where nothing is and read back against its
 * sha256. The port's folder is the host's to place, so it may be a link, as the kit home may; no folder below it
 * may be one, before the import makes the file's folder or after. The first team's import record lists every file,
 * so a stop here leaves what an undo of that team takes back.
 */

/** What the write did: every file written, or where it stopped, the files written before it named. */
export type HostImportApplied =
  | { readonly kind: 'written'; readonly files: readonly PlannedHostImport[] }
  | { readonly kind: 'stopped'; readonly reason: string; readonly written: readonly PlannedHostImport[] };

/** Writes one host file: undefined when it holds the planned text, else why not. */
async function writeHostFile(files: Files, file: PlannedHostImport): Promise<string | undefined> {
  const folder = dirname(file.target);
  const linkedBefore = await linkAbove(files, file.folder, folder);
  if (linkedBefore !== undefined) {
    return `${linkedBefore} is a link, so ${file.target} may land outside ${file.folder}`;
  }
  await files.makeFolder(folder);
  // Checked again once made: a link planted between the two checks is refused before the file is written.
  const linked = await linkOnPath(files, file.folder, folder);
  if (linked !== undefined) {
    return `${linked} is a link or is missing, so ${file.target} may land outside ${file.folder}`;
  }
  if (!(await files.createExclusive(file.target, file.text))) {
    return `${file.target} appeared since the dry run; the import never overwrites a file of ${file.host}`;
  }
  const text = await files.read(file.target);
  if (text === undefined || sha256Of(Buffer.from(text, 'utf8')) !== file.sha256) {
    return `${file.target} changed while the import wrote it`;
  }
  return undefined;
}

/** Writes each host file in the plan's order, stopping at the first that cannot go in as planned. */
export async function applyHostImport(files: Files, planned: readonly PlannedHostImport[]): Promise<HostImportApplied> {
  const written: PlannedHostImport[] = [];
  for (const file of planned) {
    const problem = await writeHostFile(files, file);
    if (problem !== undefined) {
      return { kind: 'stopped', reason: problem, written };
    }
    written.push(file);
  }
  return { kind: 'written', files: written };
}
