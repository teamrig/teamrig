import { join } from 'node:path';
import type { Roster } from '../config/roster.ts';
import type { KitConfig } from '../config/types.ts';
import { KIT_NAME, resolveKitHome } from '../core/home.ts';
import { KIT_VERSION } from '../core/version.ts';
import { HiringLog } from '../hiring/log.ts';
import { retiredSessions } from '../hiring/record.ts';
import { CORE_STEPS, type CoreStepDeps, type TeamLook } from '../install/core-steps.ts';
import { SETUP_STEPS, type SetupStepDeps, type UiLook } from '../install/setup-steps.ts';
import { checkInstall, PROBE_TIMEOUT_MS, type StepResult } from '../install/steps.ts';
import { cliLauncherFolder } from '../restore/cli-launcher.ts';
import { isDefaultKitHome } from '../restore/cli-on-path.ts';
import { VerdictStore } from '../rules/verdicts.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import type { StatusReport, StatusSeat, StatusTeam } from '../status/report.ts';
import { installedEntry, uiFolder } from '../ui/install.ts';
import type { UiPin } from '../ui/released.ts';
import { PANE_PLUGINS } from '../update/sources.ts';
import { openRuleLines } from './commands/rule-conflicts.ts';
import { hostNameOf, pathsIfKnown, pluginIfKept } from './host.ts';
import { rosterOf, type Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The install steps every host shares (install/core-steps.ts), each probed under `PROBE_TIMEOUT_MS`, side by side:
 * PATH searches and an in-process version read, no program started and no network, so a session's start can run them.
 */
export async function installResults(runtime: CliRuntime, team: TeamLook): Promise<StepResult[]> {
  const { env, platform, probe, requirements, self, userHome } = runtime;
  const kitHome = resolveKitHome(env, userHome);
  const defaultHome = isDefaultKitHome(kitHome, userHome, platform);
  const deps: CoreStepDeps = { env, platform, probe, requirements, script: self.script, kitBin: cliLauncherFolder(kitHome), defaultHome, team };
  return checkInstall(CORE_STEPS, deps, { timeoutMs: PROBE_TIMEOUT_MS, sleep: runtime.idleSleep });
}

/**
 * The roster's sessions, retired ones and `self` left out, that have no session record: no tab of theirs ever started.
 * The session asking is open now even when its record is not written yet, as at its own first start.
 */
async function unopenedOf(runtime: CliRuntime, kit: Kit, roster: Roster, self: string | undefined): Promise<string[]> {
  const { records } = await new HiringLog(runtime.files, kit.paths.hires).read();
  const retired = new Set(retiredSessions(records).map((record) => record.session));
  const live = roster.ids.filter((id) => !retired.has(id) && id !== self);
  const opened = await new SessionRecordStore(runtime.files, kit.paths).readEach(live);
  return live.filter((id) => opened.get(id) === undefined).map((id) => roster.nameOf(id) ?? id);
}

/**
 * The rule lines left to judge: none once the team judged any (a kept conflict or a cleared line), so only a team that
 * never ran the scan pays for one here.
 */
async function unjudgedRulesOf(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<number> {
  if (config.ruleConflicts.length > 0 || (await new VerdictStore(runtime.files, kit.paths.ruleVerdicts).read()).length > 0) {
    return 0;
  }
  return openRuleLines(runtime, kit, config);
}

/**
 * The task UI on this machine: the docked pane where the run's host lists it among its plugins (by either of its
 * names), else the standalone UI `teamrig ui` installs. A host that keeps no plugin list, or lists no pane, is held to
 * the standalone UI only.
 */
export async function taskUiLookOf(runtime: Pick<CliRuntime, 'files' | 'host' | 'env' | 'platform' | 'userHome'>, kitHome: string, pin: UiPin | undefined): Promise<UiLook> {
  return (await dockedPaneOf(runtime)) ?? uiLookOf(runtime, kitHome, pin);
}

async function dockedPaneOf(runtime: Pick<CliRuntime, 'files' | 'host' | 'env' | 'platform' | 'userHome'>): Promise<UiLook | undefined> {
  const plugin = pluginIfKept(runtime);
  const pluginsFolder = pathsIfKnown(runtime)?.pluginsFolder(runtime.userHome);
  if (plugin === undefined || pluginsFolder === undefined) {
    return undefined;
  }
  const text = await runtime.files.read(join(pluginsFolder, plugin.listFile));
  const installs = text === undefined ? [] : (plugin.installs(text) ?? []);
  for (const name of PANE_PLUGINS) {
    const install = installs.find((each) => each.plugin === name);
    if (install !== undefined) {
      return { kind: 'docked', plugin: name, version: install.version };
    }
  }
  return undefined;
}

/** The pinned task UI's folder under the kit home, held to the pin as `teamrig ui` holds it before it starts it. */
export async function uiLookOf(runtime: Pick<CliRuntime, 'files'>, kitHome: string, pin: UiPin | undefined): Promise<UiLook> {
  if (pin === undefined) {
    return { kind: 'unreleased' };
  }
  const installed = await installedEntry(runtime.files, uiFolder(kitHome, pin.version, pin.sha256), pin.sha256);
  switch (installed.state) {
    case 'ok':
      return { kind: 'installed', version: pin.version };
    case 'none':
      return { kind: 'missing', version: pin.version, why: 'is not installed' };
    case 'changed':
      return { kind: 'missing', version: pin.version, why: `changed since its install: ${installed.reason}` };
  }
}

/**
 * The setup flow's checks (install/setup-steps.ts) for a team whose config loaded, each under `PROBE_TIMEOUT_MS`; `self`
 * is the asking tab's session id, which counts as opened.
 */
export async function setupResults(runtime: CliRuntime, kit: Kit, config: KitConfig, self?: string): Promise<StepResult[]> {
  const roster = await rosterOf(runtime, kit, config);
  const deps: SetupStepDeps = {
    command: KIT_NAME,
    lead: roster.nameOf(config.roles.lead) ?? config.roles.lead,
    budgetOn: config.budget.enabled,
    unopened: () => unopenedOf(runtime, kit, roster, self),
    unjudgedRules: () => unjudgedRulesOf(runtime, kit, config),
    ui: () => taskUiLookOf(runtime, kit.paths.kitHome, runtime.releasedUi),
  };
  return checkInstall(SETUP_STEPS, deps, { timeoutMs: PROBE_TIMEOUT_MS, sleep: runtime.idleSleep });
}

/** The seat of the team session `id` names in `config`: the lead's, a member's, or none when `id` is no session of it. */
export function seatOf(roster: Roster, config: KitConfig, id: string | undefined): StatusSeat {
  if (id === undefined) {
    return { kind: 'unbound' };
  }
  return { kind: 'bound', id, session: roster.nameOf(id) ?? id, lead: config.roles.lead === id };
}

/**
 * The status report (status/report.ts) of this run: the running version, its AI CLI, `team`, the install probes and,
 * for `kit` when its config loaded, the setup flow's checks, read once here so `doctor` and the session-start hook
 * show the same thing.
 */
export async function readStatus(runtime: CliRuntime, team: StatusTeam, look: TeamLook, kit?: Kit): Promise<StatusReport> {
  const self = team.kind === 'team' && team.seat.kind === 'bound' ? team.seat.id : undefined;
  const [install, setup] = await Promise.all([installResults(runtime, look), kit?.load.status === 'loaded' ? setupResults(runtime, kit, kit.load.config, self) : []]);
  return { version: KIT_VERSION, host: hostNameOf(runtime), team, install, setup };
}
