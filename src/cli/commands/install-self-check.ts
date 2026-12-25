import type { ShippedHost } from '../../composition/host-ports.ts';
import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { hookLauncherProblem } from '../../kit/hook-launcher.ts';
import { isUnsupported, type HostPlugin, type HostPorts } from '../../ports/host/index.ts';
import { cliLauncherFolder } from '../../restore/cli-launcher.ts';
import { kitPluginInstall, newerPublished, olderThanKit } from '../plugin-behind.ts';
import { pluginRootOf } from '../plugin-root.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { hostPresence, installingPlugin, pluginFilePath, pluginFileText } from './setup-hosts.ts';
import { planHooksSetup } from './setup-hooks.ts';

/** The run that sets every part of teamrig up again, named in each problem's fix. */
const RERUN = `run npx ${KIT_NAME} install again`;

/**
 * `teamrig install`'s self-check, the step before the hand-off: reads back what the install set up and fails the
 * install on each part that is not there, so a step that went wrong unseen ends the run FAILED rather than leaving a
 * person to work on in an AI CLI that runs without teamrig (T7631). It reads, where each is kept: the kit home runs a
 * line (hookLauncherProblem: a current, intact version and its launcher), the user's PATH holds the kit's bin folder
 * (the persisted PATH, never this run's own, which a fresh install never has), and each AI CLI on the machine has
 * teamrig as `setup hosts` set it up: a host that installs plugins lists teamrig's, no older than
 * the kit while its marketplace publishes a newer one (T7975); a host that keeps the person's own hooks file holds
 * teamrig's hooks, as `setup hooks` would leave it. A preview only says what it will read.
 */
export async function selfCheckStep(runtime: CliRuntime, hosts: readonly ShippedHost[], write: boolean, team: string | undefined): Promise<ExitCode> {
  runtime.out.stdout('STEP self-check');
  if (!write) {
    runtime.out.stdout(`  PREVIEW the self-check reads back what the install wrote: the kit home, your PATH and ${KIT_NAME} in each AI CLI`);
    return EXIT.ok;
  }
  const problems = [...(await kitProblems(runtime)), ...(await hostProblems(runtime, hosts, team))];
  if (problems.length === 0) {
    runtime.out.stdout(`  OK ${KIT_NAME} is set up: the kit home runs it, your PATH holds it and each AI CLI here loads it`);
    return EXIT.ok;
  }
  problems.forEach((problem) => runtime.out.stdout(`  FAILED ${problem}`));
  return EXIT.failed;
}

/** Why the kit home cannot run teamrig, and whether the user's PATH lacks its bin folder. */
async function kitProblems(runtime: CliRuntime): Promise<readonly string[]> {
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const problems: string[] = [];
  const launcher = await hookLauncherProblem(runtime.files, kitHome);
  if (launcher !== undefined) {
    problems.push(`the kit home cannot run ${KIT_NAME}: ${launcher}`);
  }
  const { userPath } = runtime.restore;
  const bin = cliLauncherFolder(kitHome);
  if (!(await userPath.holds(bin))) {
    problems.push(`your PATH (${userPath.where}) does not hold ${bin}, so a new terminal finds no ${KIT_NAME}: ${RERUN}, which puts it there`);
  }
  return problems;
}

/** Each AI CLI on this machine whose setup is not what `setup hosts` leaves, with why. */
async function hostProblems(runtime: CliRuntime, hosts: readonly ShippedHost[], team: string | undefined): Promise<readonly string[]> {
  const problems: string[] = [];
  for (const shipped of hosts) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    const presence = await hostPresence(runtime, ports);
    if (presence.kind === 'absent') {
      continue;
    }
    const plugin = presence.kind === 'program' ? installingPlugin(ports) : undefined;
    const problem = plugin === undefined ? await ownFilesProblem(runtime, ports, team) : await pluginProblem(runtime, ports, plugin);
    if (problem !== undefined) {
      problems.push(`${shipped.name}: ${problem}: ${RERUN}`);
    }
  }
  return problems;
}

/** What a host whose setup is missing does until it is there. */
const RUNS_WITHOUT = `so its sessions run without ${KIT_NAME}`;

/** Why the host's plugin list, read again after the hosts step, lacks teamrig's plugin or holds one behind the kit. */
async function pluginProblem(runtime: CliRuntime, ports: HostPorts, plugin: HostPlugin): Promise<string | undefined> {
  const install = kitPluginInstall(plugin.installs(await pluginFileText(runtime, ports, plugin.listFile)) ?? []);
  const where = pluginFilePath(runtime, ports, plugin.listFile) ?? plugin.listFile;
  if (install === undefined) {
    return `its plugin list (${where}) does not hold ${KIT_NAME}'s plugin, ${RUNS_WITHOUT}`;
  }
  const newer = olderThanKit(install) ? await newerPublished(runtime, ports, plugin, install) : undefined;
  return newer === undefined ? undefined : `its ${KIT_NAME} plugin is ${install.version}, behind the kit's ${KIT_VERSION}, and its marketplace publishes ${newer}, so its sessions run old hooks`;
}

/** Why the person's own hooks file of a host that loads no plugin lacks teamrig's hooks, as `setup hooks` plans it. */
async function ownFilesProblem(runtime: CliRuntime, ports: HostPorts, team: string | undefined): Promise<string | undefined> {
  const { userHooks } = ports;
  if (isUnsupported(userHooks)) {
    return undefined;
  }
  try {
    const plan = await planHooksSetup(runtime, userHooks, pluginRootOf(runtime, 'install'), team);
    if (!plan.answer.ok) {
      return `its hooks file ${plan.target} cannot be read (${plan.answer.problem}), ${RUNS_WITHOUT}`;
    }
    return plan.answer.value.file === undefined ? undefined : `its hooks file ${plan.target} lacks ${KIT_NAME}'s hooks, ${RUNS_WITHOUT}`;
  } catch (error) {
    if (error instanceof RefusedError) {
      return `its hooks cannot be planned (${error.message}), ${RUNS_WITHOUT}`;
    }
    throw error;
  }
}
