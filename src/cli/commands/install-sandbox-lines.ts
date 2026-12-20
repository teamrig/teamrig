import { extname, join } from 'node:path';
import type { ShippedHost } from '../../composition/host-ports.ts';
import { writeTextWithBackup } from '../../config/load.ts';
import type { RestrictionConfig } from '../../config/types.ts';
import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import { isUnsupported, type ConfigPinChange, type ConfigPins, type PinnedStart } from '../../ports/host/index.ts';
import { installRecordPath, readInstallRecord, withSandboxChanges, writeInstallRecord } from '../install-record.ts';
import { RefusedError, EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { installTeam } from './install-team.ts';
import { hostPresence, type HostOutcome } from './setup-hosts.ts';

/**
 * `teamrig install`'s sandbox lines step (T7021, security condition T6953 C6): for a host where passing a start's
 * sandbox pins costs the session a feature (`SessionLauncher.configPins`, such as an AI CLI whose sessions share one
 * server), the person's own config file is set to hold the pins of the team's workspace-write restriction, so a start passes none. The settings
 * change every session of the person's, a session outside teamrig too, so the step writes them only for a team whose
 * `open.restriction.sandbox` is workspace-write: no team, or another restriction, starts with no such pins, and the
 * lines would change every session for nothing. A session whose own restriction differs passes its pins at start, as
 * before. Each setting is named in the install record with the value it had before the file is written, so `kit
 * uninstall` puts back only those; the old file is kept in the kit's backups folder. Without `write` nothing is written.
 */
export async function sandboxLinesStep(runtime: CliRuntime, hosts: readonly ShippedHost[], write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP sandbox lines');
  const pinned = await teamPins(runtime);
  const outcomes: HostOutcome[] = [];
  for (const shipped of hosts) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    if ((await hostPresence(runtime, ports)).kind === 'absent') {
      continue;
    }
    const { launcher } = ports;
    const configPins = isUnsupported(launcher) ? undefined : launcher.configPins;
    if (configPins?.write === undefined) {
      outcomes.push({ lines: [`n/a ${shipped.name}: a start passes its sandbox pins itself, at no cost to the session`], failed: false });
    } else if (pinned.why !== undefined) {
      outcomes.push({ lines: [`NOTE ${shipped.name}: ${pinned.why}, so its config is left as it is`], failed: false });
    } else {
      const target = { name: shipped.name, write: configPins.write.bind(configPins), file: configPins.ownFile(runtime.userHome) };
      outcomes.push(await hostOutcome(runtime, target, pinned.start, write));
    }
  }
  if (outcomes.length === 0) {
    outcomes.push({ lines: ['SKIPPED sandbox lines: no AI CLI was found on this machine'], failed: false });
  }
  outcomes.forEach((outcome) => outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`)));
  return outcomes.some((outcome) => outcome.failed) ? EXIT.failed : EXIT.ok;
}

/** The name a host config file's old copy is kept under in the kit's backups folder when its sandbox settings change. */
export function sandboxBackupName(hostName: string): string {
  return `${hostName.toLowerCase().replace(/[^a-z0-9]+/gu, '-')}-sandbox`;
}

/** The pins of the team's own restriction a start would pass, or why the step writes none. */
type TeamPins = { readonly start: PinnedStart; readonly why?: undefined } | { readonly why: string };

async function teamPins(runtime: CliRuntime): Promise<TeamPins> {
  const team = await installTeam(runtime);
  if (team.why !== undefined) {
    return { why: `${team.why}; a team whose sessions start under a workspace-write sandbox gets its lines from ${KIT_NAME} install in its project` };
  }
  return pinsOf(team.name, team.config.open.restriction);
}

function pinsOf(team: string, restriction: RestrictionConfig): TeamPins {
  if (restriction.sandbox !== 'workspace-write') {
    return { why: `team ${team}'s sessions start under sandbox ${restriction.sandbox ?? 'unset'}, which passes no workspace-write pins` };
  }
  return { start: { sandbox: restriction.sandbox, approval: restriction.approval, network: restriction.network, pinsInConfig: true } };
}

/** A host's own config file, and how its launcher writes the pins into it. */
interface SandboxTarget {
  readonly name: string;
  readonly write: NonNullable<ConfigPins['write']>;
  readonly file: string;
}

async function hostOutcome(runtime: CliRuntime, target: SandboxTarget, pinned: PinnedStart, write: boolean): Promise<HostOutcome> {
  const { name, file } = target;
  try {
    return await writePins(runtime, target, pinned, write);
  } catch (error) {
    if (error instanceof RefusedError) {
      return failed(name, `${file}: ${error.message}`);
    }
    throw error;
  }
}

async function writePins(runtime: CliRuntime, target: SandboxTarget, pinned: PinnedStart, write: boolean): Promise<HostOutcome> {
  const { name, file } = target;
  const text = await runtime.files.read(file);
  const written = target.write(text, pinned);
  if (!written.ok) {
    return failed(name, `${file}: ${written.problem}; nothing written`);
  }
  if (written.text === undefined) {
    return { lines: [`UNCHANGED ${name}: ${file} already holds the team's sandbox settings`], failed: false };
  }
  const steps = written.changes.map(changeLine);
  const one = written.changes.length === 1;
  const what = `${written.changes.length} sandbox setting${one ? '' : 's'}`;
  const reach = `for every ${name} session${pinned.network === true ? ', network on' : ''}`;
  if (!write) {
    return { lines: [`PREVIEW nothing written (add --yes to write) ${name}: ${what} ${one ? 'changes' : 'change'} in ${file}, ${reach}`, ...steps], failed: false };
  }
  const are = one ? 'is' : 'are';
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const recordPath = installRecordPath(kitHome);
  // Named before the file is written: a write stopped after it never leaves a setting install made that reads as the person's own.
  await writeInstallRecord(runtime.files, recordPath, withSandboxChanges(await readInstallRecord(runtime.files, recordPath), file, written.changes));
  if (text === undefined) {
    await runtime.files.write(file, written.text);
    return { lines: [`INSTALLED ${name}: ${what} ${are} in ${file}, a new file, ${reach}`, ...steps], failed: false };
  }
  const config = { configPath: file, backupsDir: join(kitHome, 'backups'), backupName: sandboxBackupName(name) };
  const backup = await writeTextWithBackup(runtime.files, config, written.text, runtime.clock, extname(file));
  return { lines: [`INSTALLED ${name}: ${what} ${are} in ${file}, ${reach}; the old file is at ${backup}`, ...steps], failed: false };
}

function changeLine(change: ConfigPinChange): string {
  return `  ${change.key}: ${change.old ?? 'unset'} -> ${change.new}`;
}

function failed(name: string, why: string): HostOutcome {
  return { lines: [`FAILED ${name}: ${why}`], failed: true };
}
