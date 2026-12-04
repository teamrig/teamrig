// `teamrig overlay install` (docs/design/overlay.md, T6118): installs the task view's packages, the exact versions this
// teamrig pins, into the kit home, where `teamrig run` loads them from. Without --yes it only says what it would fetch,
// how large it is unpacked, where it goes and the npm command it runs. npm is the one beside the running Node.js,
// started with no shell; the install runs in a staging folder and is checked before it is moved into place.
import { resolveKitHome, KIT_NAME } from '../../core/home.ts';
import { WRITE_SWITCH } from '../../core/settings-writers.ts';
import { OVERLAY_PINS, OVERLAY_UNPACKED_MB } from '../../overlay/delivery-lock.ts';
import { installOverlay, NPM_CI_ARGS, NPM_REBUILD_ARGS, type OverlayInstallOutcome } from '../../overlay/install.ts';
import { installProblem, overlayFolderOf } from '../../overlay/installed.ts';
import { findNpm } from '../../overlay/npm-program.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';

const COMMAND = `${KIT_NAME} overlay install`;

/** The npm lines the install runs on `platform`, as the person would type them. */
export function npmLinesOf(platform: NodeJS.Platform): readonly string[] {
  const ci = `npm ${NPM_CI_ARGS.join(' ')}`;
  return platform === 'linux' ? [ci, `npm ${NPM_REBUILD_ARGS.join(' ')}`] : [ci];
}

/** The lines that say what an outcome left. */
function outcomeLines(outcome: OverlayInstallOutcome): readonly string[] {
  switch (outcome.kind) {
    case 'installed':
      return [`INSTALLED ${outcome.folder}: ${KIT_NAME} run now shows the task view`];
    case 'present':
      return [`UNCHANGED ${outcome.folder}: the pinned packages are installed already`];
    case 'failed':
      return [`FAILED ${outcome.step}: ${outcome.why}`, ...outcome.tail.map((line) => `  ${line}`)];
  }
}

/**
 * `teamrig overlay install [--yes]`: previews the install, or with --yes installs the pinned packages; exit 0 when
 * they are installed, 1 when a step failed, 2 when no npm is found.
 */
export async function overlayInstall(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const folder = overlayFolderOf(kitHome);
  if (!args.switches.has(WRITE_SWITCH)) {
    if ((await installProblem(runtime.files, folder)) === undefined) {
      runtime.out.stdout(`UNCHANGED ${folder}: the pinned packages are installed already`);
      return EXIT.ok;
    }
    const preview = `PREVIEW nothing installed (add --${WRITE_SWITCH} to install)`;
    const pins = OVERLAY_PINS.map((pin) => `${pin.name}@${pin.version}`).join(', ');
    runtime.out.stdout(`${preview}: ${pins}, about ${OVERLAY_UNPACKED_MB} MB unpacked, into ${folder}`);
    runtime.out.stdout(`${preview}: runs ${npmLinesOf(runtime.platform).join(', then ')}, with your own npm settings`);
    return EXIT.ok;
  }
  const npm = await findNpm({ env: runtime.env, platform: runtime.platform, probe: runtime.probe, files: runtime.files, node: runtime.self.node });
  if (npm.kind === 'missing') {
    throw new RefusedError(`${COMMAND}: npm was found neither beside the Node.js running ${KIT_NAME} (${runtime.self.node}) nor on PATH; install npm, then run this again`);
  }
  const report = await installOverlay(
    { files: runtime.files, tree: runtime.kitTree, runner: runtime.overlay.runner, stagingName: () => runtime.newId(), clock: runtime.clock },
    { kitHome, npm: npm.program, node: runtime.self.node, platform: runtime.platform, env: runtime.env },
  );
  for (const leftover of report.cleared) {
    runtime.out.stdout(`REMOVED ${leftover}: a stopped install left it`);
  }
  for (const line of outcomeLines(report.outcome)) {
    runtime.out.stdout(line);
  }
  return report.outcome.kind === 'failed' ? EXIT.failed : EXIT.ok;
}
