import { extname, join } from 'node:path';
import type { ShippedHost } from '../../composition/host-ports.ts';
import { writeTextWithBackup } from '../../config/load.ts';
import { resolveKitHome } from '../../core/home.ts';
import { missingDenyLines, readDenyRules } from '../../doctor/deny-lines.ts';
import { isUnsupported, type HostDenyEdit, type HostPermissions } from '../../ports/host/index.ts';
import { installRecordPath, readInstallRecord, sameDenyLines, withDenyLines, writeInstallRecord } from '../install-record.ts';
import { RefusedError, EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { hostPresence, type HostOutcome } from './setup-hosts.ts';

/**
 * `teamrig install`'s deny lines step (T7021, security conditions T6953 C1): each chosen AI CLI on this machine that
 * keeps permission rules gets the secret deny lines it lacks (`HostPermissions.denyLines`, the lines doctor's DENY
 * check names) added to the person's own file (`HostDenyRules.addTo`), through the host's `edit`, which keeps every
 * other line of the file where it was. A deny line beats any hook's allow and the AI CLI's automatic approval, so it
 * keeps a session's tools off the credential homes where nothing else would. Each line added is named in the install
 * record first, so `kit uninstall` takes out only those; the old file is kept in the kit's backups folder. A host
 * without `edit` leaves the person a PENDING line saying how to add them; one that keeps no rules says n/a. Without
 * `write` nothing is written.
 */
export async function denyLinesStep(runtime: CliRuntime, hosts: readonly ShippedHost[], write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP deny lines');
  const outcomes: HostOutcome[] = [];
  for (const shipped of hosts) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    if ((await hostPresence(runtime, ports)).kind === 'absent') {
      continue;
    }
    const { permissions } = ports;
    outcomes.push(isUnsupported(permissions) ? { lines: [`n/a ${shipped.name}: ${permissions.notice}`], failed: false } : await hostOutcome(runtime, shipped.name, permissions, write));
  }
  if (outcomes.length === 0) {
    outcomes.push({ lines: ['SKIPPED deny lines: no AI CLI was found on this machine'], failed: false });
  }
  outcomes.forEach((outcome) => outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`)));
  return outcomes.some((outcome) => outcome.failed) ? EXIT.failed : EXIT.ok;
}

/** The name a file's old copy is kept under in the kit's backups folder when its deny lines change, by install or uninstall. */
export function denyBackupName(permissions: HostPermissions): string {
  return `${permissions.document.backupName}-deny`;
}

async function hostOutcome(runtime: CliRuntime, name: string, permissions: HostPermissions, write: boolean): Promise<HostOutcome> {
  const { denyRules: rules } = permissions;
  const { files, userHome } = runtime;
  const read = await readDenyRules(rules, files, userHome, userHome, runtime.platform);
  const unreadable = read.find((settings) => settings.kind === 'unreadable');
  if (rules.unreadableDropsAll && unreadable !== undefined) {
    // Lines added elsewhere would load no more than the ones already there: the file must be fixed first.
    return failed(name, `${unreadable.path} cannot be read (${unreadable.problem}), and ${name} loads no deny line while one file cannot: fix it, then run install again`);
  }
  const missing = missingDenyLines(read, permissions.denyLines(runtime.platform, userHome), rules.unreadableDropsAll);
  if (missing.length === 0) {
    return { lines: [`UNCHANGED ${name}: the secret deny lines are already in the files it loads`], failed: false };
  }
  const file = rules.addTo(userHome);
  if (rules.edit === undefined) {
    return { lines: [`PENDING ${name}: ${rules.howToAdd(file, missing)}`], failed: false };
  }
  try {
    return await addLines(runtime, { name, file, edit: rules.edit, backupName: denyBackupName(permissions) }, missing, write);
  } catch (error) {
    if (error instanceof RefusedError) {
      return failed(name, error.message);
    }
    throw error;
  }
}

/** The person's file the lines go into, how its host edits it, and the name its old copy is kept under. */
interface DenyTarget {
  readonly name: string;
  readonly file: string;
  readonly edit: HostDenyEdit;
  readonly backupName: string;
}

async function addLines(runtime: CliRuntime, target: DenyTarget, missing: readonly string[], write: boolean): Promise<HostOutcome> {
  const { name, file, edit } = target;
  const text = await runtime.files.read(file);
  const added = edit.add(text, missing);
  if (!added.ok) {
    return failed(name, `${file}: ${added.problem}; nothing written`);
  }
  if (added.value === text) {
    return { lines: [`UNCHANGED ${name}: the secret deny lines are already in ${file}`], failed: false };
  }
  const steps = missing.map((line) => `  + ${line}`);
  const what = `${missing.length} secret deny line${missing.length === 1 ? '' : 's'}`;
  if (!write) {
    return { lines: [`PREVIEW nothing written (add --yes to write) ${name}: ${what} join ${file}`, ...steps], failed: false };
  }
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const recordPath = installRecordPath(kitHome);
  const record = await readInstallRecord(runtime.files, recordPath);
  // Named before the file is written: a write stopped after it never leaves a line install added that reads as the person's own.
  const next = withDenyLines(record, file, [...(record.deny.get(file) ?? []), ...missing]);
  if (!sameDenyLines(record, next)) {
    await writeInstallRecord(runtime.files, recordPath, next);
  }
  if (text === undefined) {
    await runtime.files.write(file, added.value);
    return { lines: [`INSTALLED ${name}: ${what} are in ${file}, a new file`, ...steps], failed: false };
  }
  const config = { configPath: file, backupsDir: join(kitHome, 'backups'), backupName: target.backupName };
  const backup = await writeTextWithBackup(runtime.files, config, added.value, runtime.clock, extname(file));
  return { lines: [`INSTALLED ${name}: ${what} are in ${file}; the old file is at ${backup}`, ...steps], failed: false };
}

function failed(name: string, why: string): HostOutcome {
  return { lines: [`FAILED ${name}: ${why}`], failed: true };
}
