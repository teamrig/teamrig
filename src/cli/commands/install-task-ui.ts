import type { ShippedHost } from '../../composition/host-ports.ts';
import { resolveKitHome } from '../../core/home.ts';
import { PANE_MARKETPLACE } from '../../kit/kit-marketplace.ts';
import { isUnsupported, type HostPlugin, type HostPorts, type PluginInstall } from '../../ports/host/index.ts';
import { releasedEntry, type UiPin } from '../../ui/released.ts';
import { OLD_PANE_PLUGIN, PANE_PLUGIN } from '../../update/sources.ts';
import { runSteps } from '../../update/runner.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { uiLookOf } from '../status.ts';
import { hostPresence, pluginFileText, type FoundProgram, type HostOutcome } from './setup-hosts.ts';

/**
 * `teamrig install`'s task UI step: each chosen AI CLI on this machine gets the task UI. One whose program installs
 * plugins gets it docked, the `teamrig-ui` plugin from teamrig-pane's marketplace, and a machine docked under the old
 * `teamrig-pane` name is moved off it (the every-project install uninstalled, a project's own install named for the
 * person to remove there). Every other AI CLI found here shares the standalone UI `teamrig ui` starts: the release
 * this teamrig pins, fetched once into the kit home and held to the pin's sha256. Without `write` it runs and fetches
 * nothing; a host absent from the machine gets nothing, as the hosts step already said.
 */
export async function taskUiStep(runtime: CliRuntime, hosts: readonly ShippedHost[], write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP task UI');
  const outcomes: HostOutcome[] = [];
  const standalone: string[] = [];
  for (const shipped of hosts) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    const presence = await hostPresence(runtime, ports);
    if (presence.kind === 'absent') {
      continue;
    }
    const { plugin } = ports;
    if (presence.kind === 'program' && !isUnsupported(plugin) && plugin.installSteps !== undefined) {
      outcomes.push(await dockedUi(runtime, { name: shipped.name, ports, plugin, program: presence.program }, write));
    } else {
      standalone.push(shipped.name);
    }
  }
  if (standalone.length > 0) {
    outcomes.push(await standaloneUi(runtime, standalone, write));
  }
  if (outcomes.length === 0) {
    outcomes.push({ lines: ['SKIPPED the task UI: no AI CLI was found on this machine'], failed: false });
  }
  outcomes.forEach((outcome) => outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`)));
  return outcomes.some((outcome) => outcome.failed) ? EXIT.failed : EXIT.ok;
}

/** A host whose own program installs plugins, found on this machine. */
interface DockingHost {
  readonly name: string;
  readonly ports: HostPorts;
  readonly plugin: HostPlugin;
  readonly program: FoundProgram;
}

/**
 * The task UI docked in `host`: `teamrig-ui` installed through its program unless its plugin list holds it, and each
 * every-project install of the old `teamrig-pane` uninstalled where the host names how. A project's own install of the
 * old name is left to the person, named in a NOTE, as it lives in that project's settings.
 */
async function dockedUi(runtime: CliRuntime, host: DockingHost, write: boolean): Promise<HostOutcome> {
  const { name, ports, plugin, program } = host;
  const installs = plugin.installs(await pluginFileText(runtime, ports, plugin.listFile)) ?? [];
  const current = installs.find((each) => each.plugin === PANE_PLUGIN);
  const olds = installs.filter((each) => each.plugin === OLD_PANE_PLUGIN);
  const removable = plugin.uninstallSteps === undefined ? [] : uniqueByKey(olds.filter((each) => each.reach.kind === 'every project'));
  const notes = olds.filter((each) => !removable.includes(each)).map((each) => `  NOTE ${name}: ${oldInstallNote(each)}`);
  const steps = [
    ...(current === undefined ? (plugin.installSteps?.(await pluginFileText(runtime, ports, plugin.marketplacesFile), PANE_PLUGIN, PANE_MARKETPLACE.name, PANE_MARKETPLACE.repository) ?? []) : []),
    ...removable.flatMap((each) => plugin.uninstallSteps?.(OLD_PANE_PLUGIN, each.marketplace) ?? []),
  ];
  if (steps.length === 0) {
    return { lines: [`UNCHANGED ${name}: the docked task UI ${PANE_PLUGIN} ${current?.version ?? ''} is installed`.trimEnd(), ...notes], failed: false };
  }
  const what = [
    ...(current === undefined ? [`docks the task UI ${PANE_PLUGIN} from the ${PANE_MARKETPLACE.name} marketplace (${PANE_MARKETPLACE.repository})`] : []),
    ...(removable.length > 0 ? [`uninstalls ${OLD_PANE_PLUGIN}, its name before the rename`] : []),
  ].join(' and ');
  const runLine = (step: readonly string[]): string => [program.name, ...step].join(' ');
  if (!write) {
    return { lines: [`PREVIEW nothing run (add --yes to run) ${name}: ${what}`, ...steps.map((step) => `  RUN ${runLine(step)}`), ...notes], failed: false };
  }
  const outcome = await runSteps({ hooks: runtime.hooks, env: runtime.env, program: program.found, name: program.name, cwd: runtime.userHome }, steps);
  if (!outcome.ok) {
    return { lines: [`FAILED ${name}: ${outcome.step}${outcome.said === '' ? '' : `: ${outcome.said.slice(0, 300)}`}`, ...notes], failed: true };
  }
  return { lines: [`INSTALLED ${name}: the task UI ${PANE_PLUGIN} is docked; a new session shows it`, ...notes], failed: false };
}

/** One install per host key: the host uninstalls a plugin by its key, once. */
function uniqueByKey(installs: readonly PluginInstall[]): readonly PluginInstall[] {
  return installs.filter((each, at) => installs.findIndex((other) => other.key === each.key) === at);
}

function oldInstallNote(install: PluginInstall): string {
  const where = install.reach.kind === 'project' ? `the project ${install.reach.path}` : 'a scope teamrig cannot tell';
  return `${OLD_PANE_PLUGIN}, the task UI's name before the rename, is still installed for ${where}; uninstall it there`;
}

/** The standalone task UI the hosts `names` share: the release this teamrig pins, in the kit home. */
async function standaloneUi(runtime: CliRuntime, names: readonly string[], write: boolean): Promise<HostOutcome> {
  const pin: UiPin | undefined = runtime.releasedUi;
  const forHosts = `for ${names.join(', ')}`;
  if (pin === undefined) {
    return { lines: [`SKIPPED the task UI ${forHosts}: this teamrig pins no released UI`], failed: false };
  }
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const look = await uiLookOf(runtime, kitHome, pin);
  if (look.kind === 'installed') {
    return { lines: [`UNCHANGED the task UI ${pin.version} ${forHosts} is installed; teamrig ui starts it`], failed: false };
  }
  if (!write) {
    return { lines: [`PREVIEW nothing fetched (add --yes to fetch) the task UI ${pin.version} ${forHosts}: from ${pin.url}, held to its sha256, not started`], failed: false };
  }
  const released = await releasedEntry({ files: runtime.files, http: runtime.http, nonce: () => runtime.newId() }, kitHome, pin);
  if (!released.ok) {
    return { lines: [`FAILED the task UI ${pin.version} ${forHosts}: ${released.reason}`], failed: true };
  }
  return { lines: [`INSTALLED the task UI ${pin.version} ${forHosts}; teamrig ui starts it`], failed: false };
}
