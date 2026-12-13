import { resolveKitHome } from '../../core/home.ts';
import { KIT_VERSION } from '../../core/version.ts';
import type { MachineStep } from '../../restore/install-plan.ts';
import { lowerRecordSteps } from '../../restore/launcher-refresh.ts';
import type { JsonRecord } from '../../core/guards.ts';
import type { StatusLine, StatusLineAnswer, StatusLinePlan } from '../../ports/host/index.ts';
import type { Checked } from '../../setup/team-create.ts';
import { LAUNCHER_SCRIPT, launcherPath } from '../../statusline/launcher.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { checked, readUserSettings, settingsTargetOf, writeUserSettings, type UserSettings, type SettingsTarget } from '../user-settings.ts';
import { statusLineOf } from '../host.ts';
import { underRecordLock } from '../launcher-record-lock.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

/**
 * `statusline install` and `statusline uninstall`: make `teamrig statusline` Claude Code's status line, or
 * take it back out. They change the person's own Claude Code settings on this machine, not a team's, so
 * any session or person may run them. Without --yes they only show the change; with it, the old settings
 * file is kept in the kit's backups folder first. The launcher is written before the settings name it,
 * and removed only after they stop naming it. The launcher refresh at each session start rewrites the same
 * file (src/restore/launcher-refresh.ts), so with --yes both take its record lock while they read and write,
 * as `restore install` does, and an install that writes the launcher first lowers a record naming a newer
 * version to its own: an older teamrig on the PATH writes its older text, which the next start of a newer
 * one then writes back. The parts are exported for `teamrig install`'s status line step, which runs them for
 * each AI CLI on the machine under one lock.
 */

/** `statusline install [--yes]`. */
export async function install(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const port = statusLineOf(runtime);
  const target = settingsTargetOf(runtime);
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const launcher = launcherPath(kitHome);
  return underRecordLock(args, runtime, kitHome, async () => {
    const settings = checked(await settingsChangeOf(runtime, port, target, (json) => port.install(json, launcher)));
    const write = await launcherWriteOf(runtime, kitHome);
    return apply(args, runtime, { settings, write, remove: undefined }, 'teamrig is already the status line');
  });
}

/** `statusline uninstall [--yes]`. */
export async function uninstall(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const port = statusLineOf(runtime);
  const target = settingsTargetOf(runtime);
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const launcher = launcherPath(kitHome);
  return underRecordLock(args, runtime, kitHome, async () => {
    const settings = checked(await settingsChangeOf(runtime, port, target, (json) => port.uninstall(json, launcher)));
    const there = (await runtime.files.read(launcher)) !== undefined;
    return apply(args, runtime, { settings, write: undefined, remove: there ? launcher : undefined }, 'teamrig is not the status line');
  });
}

/** The launcher written before any settings name it, when its text is not this version's. */
export interface LauncherWrite {
  readonly path: string;
  /** The launcher record's lowering, taken before the launcher is written. */
  readonly lower: readonly MachineStep[];
}

/** The launcher's write, or undefined when the file already holds this version's text. */
export async function launcherWriteOf(runtime: CliRuntime, kitHome: string): Promise<LauncherWrite | undefined> {
  const path = launcherPath(kitHome);
  if ((await runtime.files.read(path)) === LAUNCHER_SCRIPT) {
    return undefined;
  }
  return { path, lower: await lowerRecordSteps(runtime.files, kitHome, KIT_VERSION, runtime.clock.now()) };
}

/** The launcher write's lines, as a preview and a write show them. */
export function launcherWriteLines(write: LauncherWrite): readonly string[] {
  return [...write.lower.map((step) => step.line), `WRITE ${write.path}`];
}

export async function writeLauncher(runtime: CliRuntime, write: LauncherWrite): Promise<void> {
  for (const step of write.lower) {
    await step.act();
  }
  await runtime.files.write(write.path, LAUNCHER_SCRIPT);
}

/** One settings file's status line change. */
export interface SettingsChange {
  readonly target: SettingsTarget;
  readonly settings: UserSettings;
  readonly plan: StatusLinePlan;
  /** The setting the plan changes, as the host names it. */
  readonly setting: string;
}

/** The change `plan` makes to the settings file `target` names, or the host's reason it cannot. */
export async function settingsChangeOf(
  runtime: CliRuntime,
  port: StatusLine,
  target: SettingsTarget,
  plan: (settings: JsonRecord) => StatusLineAnswer,
): Promise<Checked<SettingsChange>> {
  const settings = await readUserSettings(runtime, target.settingsPath);
  const answer = plan(settings.json);
  return answer.ok ? { ok: true, value: { target, settings, plan: answer.value, setting: port.setting } } : answer;
}

/** The change's line, or undefined when the settings stay as they are. */
export function settingsChangeLine(change: SettingsChange): string | undefined {
  const { plan } = change;
  return plan.settings === undefined ? undefined : `CHANGE ${change.target.settingsPath} ${change.setting}.command: ${shown(plan.before)} -> ${shown(plan.after)}`;
}

/** Writes the change, if any; returns where the old settings file was kept. */
export async function writeSettingsChange(runtime: CliRuntime, change: SettingsChange): Promise<string | undefined> {
  const next = change.plan.settings;
  return next === undefined ? undefined : writeUserSettings(runtime, change.target, change.settings, next);
}

interface Change {
  readonly settings: SettingsChange;
  readonly write: LauncherWrite | undefined;
  /** The launcher to remove after the settings stop naming it. */
  readonly remove: string | undefined;
}

async function apply(args: ParsedArgs, runtime: CliRuntime, change: Change, unchanged: string): Promise<ExitCode> {
  const { settings, write, remove } = change;
  const settingsLine = settingsChangeLine(settings);
  if (settingsLine === undefined && write === undefined && remove === undefined) {
    runtime.out.stdout(`UNCHANGED ${settings.target.settingsPath}: ${unchanged}`);
    return EXIT.ok;
  }
  const steps = [
    ...(write === undefined ? [] : launcherWriteLines(write)),
    ...(settingsLine === undefined ? [] : [settingsLine]),
    ...(remove === undefined ? [] : [`REMOVE ${remove}`]),
  ].map((line) => `  ${line}`);
  if (!args.switches.has('yes')) {
    runtime.out.stdout('PREVIEW nothing written (add --yes to write)');
    steps.forEach((line) => runtime.out.stdout(line));
    return EXIT.ok;
  }
  if (write !== undefined) {
    await writeLauncher(runtime, write);
  }
  const backup = await writeSettingsChange(runtime, settings);
  if (remove !== undefined) {
    await runtime.files.remove(remove);
  }
  runtime.out.stdout(`WROTE the changes below${backup === undefined ? '' : `; the old settings file is at ${backup}`}`);
  steps.forEach((line) => runtime.out.stdout(line));
  return EXIT.ok;
}

function shown(command: string | undefined): string {
  return command ?? '(none)';
}
