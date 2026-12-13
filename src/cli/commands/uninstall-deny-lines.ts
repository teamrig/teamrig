import { extname, join } from 'node:path';
import { writeTextWithBackup } from '../../config/load.ts';
import { isUnsupported } from '../../ports/host/index.ts';
import { installRecordPath, readInstallRecord, withDenyLines, writeInstallRecord, type InstallRecord } from '../install-record.ts';
import { RefusedError, type CliRuntime } from '../runtime.ts';
import { denyBackupName } from './install-deny-lines.ts';

/**
 * `kit uninstall`'s counterpart of install's deny lines step (T7021, security conditions T6953 C1): in each file the
 * install record names, it takes out exactly the deny lines install added there, through the host's `edit`, so a line
 * the person wrote, or one equal to it in another form, stays. Every file is read and planned before anything is
 * written, and one the host cannot read refuses the whole run. A file the person removed, or one that holds none of
 * the lines any more, is only dropped from the record.
 */

/** One file install added deny lines to, as `kit uninstall` found it. */
export interface DenyRemoval {
  readonly file: string;
  /** The file's text with the recorded lines out; undefined when the file is gone. */
  readonly text: string | undefined;
  /** How many of the recorded lines the file still held. */
  readonly removed: number;
  readonly backupName: string;
}

/** The plan: each recorded file of a host that edits its deny lines, and the record they came from. */
export interface DenyRemovals {
  readonly removals: readonly DenyRemoval[];
  readonly record: InstallRecord;
}

/** Reads the record and each file it names, planning the removals before anything is written. */
export async function denyRemovals(runtime: CliRuntime, kitHome: string): Promise<DenyRemovals> {
  const record = await readInstallRecord(runtime.files, installRecordPath(kitHome));
  const removals: DenyRemoval[] = [];
  for (const shipped of Object.values(runtime.shippedHosts)) {
    const { permissions } = shipped.ports({ env: runtime.env, platform: runtime.platform });
    if (isUnsupported(permissions)) continue;
    const { edit } = permissions.denyRules;
    const file = permissions.denyRules.addTo(runtime.userHome);
    const recorded = record.deny.get(file);
    if (edit === undefined || recorded === undefined) continue;
    const backupName = denyBackupName(permissions);
    const text = await runtime.files.read(file);
    if (text === undefined) {
      removals.push({ file, text: undefined, removed: 0, backupName });
      continue;
    }
    const answer = edit.remove(text, recorded);
    if (!answer.ok) {
      throw new RefusedError(`teamrig kit uninstall: ${file}: ${answer.problem}; nothing removed`);
    }
    const removed = recorded.filter((line) => {
      const one = edit.remove(text, [line]);
      return one.ok && one.value !== text;
    }).length;
    removals.push({ file, text: answer.value, removed, backupName });
  }
  return { removals, record };
}

/** The line a preview prints for one file. */
export function denyRemovalPreview(removal: DenyRemoval, preview: string): string {
  return removal.removed === 0 ? `UNCHANGED ${removal.file}: it holds none of the deny lines install added` : `${preview} ${removal.file}: deny lines removed ${removal.removed}`;
}

/**
 * Writes each file that held recorded lines, its old copy kept in the kit's backups folder, then drops every planned
 * file from the record, the record removed once it names nothing. The files go first: a run stopped between them
 * leaves a record naming lines no longer there, which the next run only drops.
 */
export async function removeDenyLines(runtime: CliRuntime, kitHome: string, plan: DenyRemovals): Promise<void> {
  let record = plan.record;
  for (const removal of plan.removals) {
    if (removal.text !== undefined && removal.removed > 0) {
      const target = { configPath: removal.file, backupsDir: join(kitHome, 'backups'), backupName: removal.backupName };
      const backup = await writeTextWithBackup(runtime.files, target, removal.text, runtime.clock, extname(removal.file));
      runtime.out.stdout(`WROTE ${removal.file}: deny lines removed ${removal.removed}; the old file is at ${backup}`);
    }
    record = withDenyLines(record, removal.file, []);
  }
  if (plan.removals.length === 0) return;
  const path = installRecordPath(kitHome);
  if (record.deny.size === 0 && Object.keys(record.rest).length === 0) {
    await runtime.files.remove(path);
  } else {
    await writeInstallRecord(runtime.files, path, record);
  }
}
