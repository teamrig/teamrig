import type { ShippedHost } from '../../composition/host-ports.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { isUnsupported, type HostPorts, type TitleSwitch } from '../../ports/host/index.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readUserSettings, settingsTargetFor, writeUserSettings, type SettingsTarget, type UserSettings } from '../user-settings.ts';
import { hostPresence, type HostOutcome } from './setup-hosts.ts';

/**
 * `teamrig install`'s tab title step: each chosen AI CLI on this machine that writes the terminal tab's title of its
 * own gets its switch that leaves the title to teamrig's hooks turned on, in the object of its user settings that sets
 * each session's environment (the title switch's `settingsEnv`), so a tab shows the session's task and state. A host
 * that writes no title says n/a, as teamrig's always shows; one whose switch has no settings object to live in says
 * n/a with the variable the person sets instead. Settings that do not read, or whose object is not one, fail that
 * host alone, nothing written. Without `write` it writes nothing.
 */
export async function tabTitleStep(runtime: CliRuntime, hosts: readonly ShippedHost[], write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP tab title');
  const outcomes: HostOutcome[] = [];
  for (const shipped of hosts) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    if ((await hostPresence(runtime, ports)).kind !== 'absent') {
      outcomes.push(await hostOutcome(runtime, shipped.name, ports, write));
    }
  }
  if (outcomes.length === 0) {
    outcomes.push({ lines: ['SKIPPED the tab title: no AI CLI was found on this machine'], failed: false });
  }
  outcomes.forEach((outcome) => outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`)));
  return outcomes.some((outcome) => outcome.failed) ? EXIT.failed : EXIT.ok;
}

async function hostOutcome(runtime: CliRuntime, name: string, ports: HostPorts, write: boolean): Promise<HostOutcome> {
  const { hooks, paths } = ports;
  if (isUnsupported(hooks)) {
    return said(`n/a ${name}: ${hooks.notice}`);
  }
  const { titleSwitch } = hooks;
  if (titleSwitch === undefined) {
    return said(`n/a ${name}: it writes no tab title of its own, so teamrig's always shows`);
  }
  const key = titleSwitch.settingsEnv;
  if (key === undefined) {
    return said(`n/a ${name}: it keeps no settings that set a session's environment; set ${titleSwitch.variable}=${titleSwitch.value} where it starts`);
  }
  if (isUnsupported(paths)) {
    return said(`n/a ${name}: ${paths.notice}`);
  }
  try {
    return await switchOutcome(runtime, name, { titleSwitch, key, target: settingsTargetFor(runtime, paths) }, write);
  } catch (error) {
    if (error instanceof RefusedError) {
      return { lines: [`FAILED ${name}: ${error.message}`], failed: true };
    }
    throw error;
  }
}

interface SwitchPlace {
  readonly titleSwitch: TitleSwitch;
  /** The settings key whose object sets each session's environment. */
  readonly key: string;
  readonly target: SettingsTarget;
}

async function switchOutcome(runtime: CliRuntime, name: string, place: SwitchPlace, write: boolean): Promise<HostOutcome> {
  const { titleSwitch, key, target } = place;
  const where = target.settingsPath;
  const settings = await readUserSettings(runtime, where);
  const env = envOf(settings, key, where);
  const { variable, value } = titleSwitch;
  const now = env[variable];
  if (titleSwitch.on({ [variable]: typeof now === 'string' ? now : undefined })) {
    return said(`UNCHANGED ${name}: ${key}.${variable} is already on in ${where}`);
  }
  const line = `  CHANGE ${where} ${key}.${variable}: ${now === undefined ? '(none)' : JSON.stringify(now)} -> ${value}`;
  if (!write) {
    return said(`PREVIEW nothing written (add --yes to write) ${name}: its own tab title gives way to teamrig's`, line);
  }
  const backup = await writeUserSettings(runtime, target, settings, { ...settings.json, [key]: { ...env, [variable]: value } });
  const kept = backup === undefined ? '' : `; the old settings file is at ${backup}`;
  return said(`INSTALLED ${name}: teamrig's tab title stays, ${key}.${variable} is on in ${where}${kept}; a new session shows it`, line);
}

/** The settings' environment object under `key`, empty when there is none; refused when it is not an object. */
function envOf(settings: UserSettings, key: string, where: string): JsonRecord {
  const env = settings.json[key];
  if (env === undefined) {
    return {};
  }
  if (!isRecord(env)) {
    throw new RefusedError(`${where} ${key} is not a JSON object; nothing written`);
  }
  return env;
}

function said(...lines: readonly string[]): HostOutcome {
  return { lines, failed: false };
}
