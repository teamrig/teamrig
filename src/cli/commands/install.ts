import type { ShippedHost } from '../../composition/host-ports.ts';
import { KIT_NAME, resolveKitHome } from '../../core/home.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { readKitCurrent, type KitSource } from '../../kit/kit-versions.ts';
import { describeRequirement } from '../../requirements/requirements.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { hostNameIfKnown } from '../host.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { ASK_SWITCH, askYes, mayAskYes } from '../terminal-yes.ts';
import { handOffStep } from './install-hand-off.ts';
import { indentedRun } from './install-indent.ts';
import { inputsStep, type InputsMode } from './install-inputs.ts';
import { autoModeStep } from './install-automode.ts';
import { denyLinesStep } from './install-deny-lines.ts';
import { gitHooksStep } from './install-git-hooks.ts';
import { restoreStep } from './install-restore.ts';
import { sandboxLinesStep } from './install-sandbox-lines.ts';
import { statusLineStep } from './install-status-line.ts';
import { tabTitleStep } from './install-tab-title.ts';
import { taskUiStep } from './install-task-ui.ts';
import { installKitRelease, releaseSourceOf } from './kit.ts';
import { hostSetup } from './setup-hosts.ts';

/**
 * `teamrig install [--tag <tag> --commit <sha>] [--host <id>] [--yes]`: sets teamrig up on this machine in one run, in
 * steps: the prerequisites teamrig needs (Node.js, git, each AI CLI's version), the kit (the running release
 * copied into the kit home, its launcher written and `teamrig` put on PATH, as `kit install` does), then each AI CLI
 * teamrig ships an adapter for, or only the one `--host` names, as `setup hosts` does, then the task UI for those AI
 * CLIs (install-task-ui.ts): docked where the AI CLI installs plugins, else the pinned standalone UI, then teamrig's
 * status line in each of them that draws one (install-status-line.ts), then teamrig's allow rules in each that keeps
 * permission rules (install-automode.ts), then the secret deny lines each of those lacks, added to the person's own
 * file and named in the install record so `kit uninstall` takes out only those (install-deny-lines.ts), then, in a team, the secret scan and commit
 * stamp lines in a marked block of each team repository's git hook scripts (install-git-hooks.ts), then, in a team
 * whose sessions start under a workspace-write sandbox, its sandbox settings in the person's own config of each AI CLI
 * where passing them at start costs the session a feature (install-sandbox-lines.ts), then the switch in
 * each that leaves the tab's title to teamrig (install-tab-title.ts), then the logon check and shortcut that restore the sessions after a
 * crash or reboot, once for the machine (install-restore.ts), then the inputs a person chooses or holds: kit
 * auto-update, the team's repository keys and owner key (install-inputs.ts), and last the hand-off: the problems the
 * install's own checks still find, then, numbered, what its person does by hand in each AI CLI, a new terminal and
 * each one-time step the team waits on (install-hand-off.ts). Without --yes it shows what each step would do
 * and writes nothing; in the person's own terminal it then asks one yes and goes on with it, asking each input left
 * open, so a person types one command and answers there; --yes asks nothing and leaves a PENDING line per open input. A failed prerequisite is named and the rest still runs; a failed
 * kit step skips the steps after it, which run on the kit. Any failure exits 1; a run with nothing left to do
 * says UNCHANGED.
 * Its write is a settings writer's (src/core/settings-writers.ts): it installs the code every host's guards run and
 * writes their hooks, so only the person runs it.
 *
 * `--ask` previews and asks the same yes, writing nothing either way, and exits EXIT.yes only on a typed yes: the npm
 * bootstrap runs a staged release's `install --ask`, so the yes is asked under that release's own check of who runs
 * it (the bootstrap carries no host's marks), and goes on with the write itself.
 */
export async function install(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const asking = args.switches.has(ASK_SWITCH);
  if (asking && args.switches.has(WRITE_SWITCH)) {
    throw new UsageError(`teamrig install: --${ASK_SWITCH} only asks the yes that --${WRITE_SWITCH} gives; give one of them`);
  }
  const source = args.flags.has('tag') || args.flags.has('commit') ? releaseSourceOf(args, 'install') : undefined;
  const run = (mode: InputsMode): Promise<ExitCode> => installSteps(args, runtime, source, mode);
  if (args.switches.has(WRITE_SWITCH)) {
    return run('defaults');
  }
  const previewed = await run('preview');
  if (!mayAskYes(runtime)) {
    if (!asking) {
      runtime.out.stdout(`NOTE nothing written: run ${KIT_NAME} install --${WRITE_SWITCH} in your own terminal to install`);
    }
    return previewed;
  }
  if (!(await askYes(runtime, `Install ${KIT_NAME} ${KIT_VERSION} as shown?`))) {
    runtime.out.stdout('NOTE nothing written: no yes was typed');
    return previewed;
  }
  return asking ? EXIT.yes : run('ask');
}

/** Every step in order; `mode` says whether it writes (any but `preview`) and whether the inputs step may ask. */
async function installSteps(args: ParsedArgs, runtime: CliRuntime, source: KitSource | undefined, mode: InputsMode): Promise<ExitCode> {
  const write = mode !== 'preview';
  const prerequisites = await prerequisitesStep(runtime);
  const kit = await kitStep(runtime, source, write);
  const hosts = kit === EXIT.ok ? await hostsStep(args, runtime, write) : skippedHosts(runtime);
  const taskUi = kit === EXIT.ok ? await taskUiStep(runtime, chosenHosts(args, runtime), write) : skippedOnKit(runtime, 'task UI');
  const statusLine = kit === EXIT.ok ? await statusLineStep(runtime, chosenHosts(args, runtime), write) : skippedOnKit(runtime, 'status line');
  const autoMode = kit === EXIT.ok ? await autoModeStep(runtime, chosenHosts(args, runtime), write) : skippedOnKit(runtime, 'auto mode');
  const denyLines = kit === EXIT.ok ? await denyLinesStep(runtime, chosenHosts(args, runtime), write) : skippedOnKit(runtime, 'deny lines');
  const gitHooks = kit === EXIT.ok ? await gitHooksStep(runtime, write) : skippedOnKit(runtime, 'git hooks');
  const sandboxLines = kit === EXIT.ok ? await sandboxLinesStep(runtime, chosenHosts(args, runtime), write) : skippedOnKit(runtime, 'sandbox lines');
  const tabTitle = kit === EXIT.ok ? await tabTitleStep(runtime, chosenHosts(args, runtime), write) : skippedOnKit(runtime, 'tab title');
  const restore = kit === EXIT.ok ? await restoreStep(runtime, write) : skippedOnKit(runtime, 'restore');
  const inputs = kit === EXIT.ok ? await inputsStep(runtime, mode) : skippedOnKit(runtime, 'inputs');
  const handOff = kit === EXIT.ok ? await handOffStep(runtime, chosenHosts(args, runtime), write) : skippedOnKit(runtime, 'hand-off');
  const codes = [prerequisites, kit, hosts, taskUi, statusLine, autoMode, denyLines, gitHooks, sandboxLines, tabTitle, restore, inputs, handOff];
  return codes.every((code) => code === EXIT.ok) ? EXIT.ok : EXIT.failed;
}

/** A step that runs on the kit, skipped as the kit's step failed. */
function skippedOnKit(runtime: CliRuntime, step: string): ExitCode {
  runtime.out.stdout(`STEP ${step}`);
  runtime.out.stdout(`  SKIPPED the ${step}: it runs on the kit, whose step failed`);
  return EXIT.ok;
}

/** What teamrig needs on the machine: each problem named with its fix; none stops the other steps. */
async function prerequisitesStep(runtime: CliRuntime): Promise<ExitCode> {
  runtime.out.stdout('STEP prerequisites');
  const problems = await runtime.requirements.problems();
  if (problems.length === 0) {
    runtime.out.stdout('  UNCHANGED every prerequisite is met');
    return EXIT.ok;
  }
  problems.forEach((problem) => runtime.out.stdout(`  FAILED ${describeRequirement(problem, { command: KIT_NAME, host: hostNameIfKnown(runtime) })}`));
  return EXIT.failed;
}

/**
 * The running release in the kit home: installed from the release the run names, else taken as it is when the kit
 * home already runs this version, else failed, naming the run that names the release.
 */
async function kitStep(runtime: CliRuntime, source: KitSource | undefined, write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP kit');
  if (source !== undefined) {
    return indentedRun(runtime, async (indented) => {
      try {
        return await installKitRelease(indented, source, write, 'install');
      } catch (error) {
        if (error instanceof RefusedError) {
          indented.out.stdout(`FAILED ${error.message}`);
          return EXIT.failed;
        }
        throw error;
      }
    });
  }
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const current = await readKitCurrent(runtime.files, kitHome);
  if (current?.version === KIT_VERSION) {
    runtime.out.stdout(`  UNCHANGED ${KIT_NAME} ${KIT_VERSION} is current in ${kitHome}`);
    return EXIT.ok;
  }
  runtime.out.stdout(
    `  FAILED ${KIT_NAME} ${KIT_VERSION} is not installed in ${kitHome}, and this run names no release to install: ` +
      `run npx ${KIT_NAME} install, which names it`,
  );
  return EXIT.failed;
}

/** Each AI CLI teamrig ships an adapter for, or only the one the run's --host names. */
async function hostsStep(args: ParsedArgs, runtime: CliRuntime, write: boolean): Promise<ExitCode> {
  runtime.out.stdout('STEP hosts');
  const team = args.common.get('team');
  let failed = false;
  for (const shipped of chosenHosts(args, runtime)) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    const outcome = await hostSetup(runtime, shipped.name, ports, write, team);
    outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`));
    failed ||= outcome.failed;
  }
  return failed ? EXIT.failed : EXIT.ok;
}

function skippedHosts(runtime: CliRuntime): ExitCode {
  runtime.out.stdout('STEP hosts');
  runtime.out.stdout(`  SKIPPED every AI CLI: their hooks run the kit, whose step failed`);
  return EXIT.ok;
}

function chosenHosts(args: ParsedArgs, runtime: CliRuntime): readonly ShippedHost[] {
  const name = args.flags.get('host');
  if (name === undefined) {
    return Object.values(runtime.shippedHosts);
  }
  const named = runtime.shippedHosts[name];
  if (named === undefined) {
    throw new RefusedError(`teamrig install: --host ${name} names no AI CLI teamrig ships an adapter for`);
  }
  return [named];
}
