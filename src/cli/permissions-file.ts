import { join } from 'node:path';
import { writeTextWithBackup } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import { resolveKitHome } from '../core/home.ts';
import type { PermissionsDocument } from '../ports/host/index.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import type { SettingsTarget, UserSettings } from './user-settings.ts';

/**
 * The person's own permission rules file, as the commands that change it read and write it: where the host's
 * permissions document puts it, read and written in that document's format. A missing file reads as empty and one the
 * document cannot read is refused before anything is written; a write keeps the old file in the kit's backups folder
 * first, under the document's backup name.
 */

/** Where the rules file lives on this machine, where its old copy is kept and where the allow record is. */
export function permissionsTargetOf(runtime: Pick<CliRuntime, 'env' | 'userHome'>, document: PermissionsDocument): SettingsTarget {
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  return {
    settingsPath: document.path(runtime.userHome),
    backupsDir: join(kitHome, 'backups'),
    allowRecordPath: join(kitHome, 'synced-allow-rules.json'),
  };
}

/** The rules file's record; a missing file reads as empty, one the document cannot read is refused, never quoted. */
export async function readPermissionsFile(runtime: Pick<CliRuntime, 'files'>, document: PermissionsDocument, path: string): Promise<UserSettings> {
  const text = await runtime.files.read(path);
  if (text === undefined) {
    return { json: {}, exists: false };
  }
  const parsed = document.parse(text);
  if (!parsed.ok) {
    throw new RefusedError(`${path}: ${parsed.problem}; nothing written`);
  }
  return { json: parsed.value, exists: true };
}

/** Writes the record in the document's format, keeping the old file first when there was one; returns where it was kept. */
export async function writePermissionsFile(
  runtime: Pick<CliRuntime, 'files' | 'clock'>,
  document: PermissionsDocument,
  target: SettingsTarget,
  settings: UserSettings,
  next: JsonRecord,
): Promise<string | undefined> {
  const text = document.format(next);
  if (!settings.exists) {
    await runtime.files.write(target.settingsPath, text);
    return undefined;
  }
  const config = { configPath: target.settingsPath, backupsDir: target.backupsDir, backupName: document.backupName };
  return writeTextWithBackup(runtime.files, config, text, runtime.clock, document.backupExtension);
}
