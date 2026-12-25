import { chmod } from 'node:fs/promises';
import type { Files } from '../core/files.ts';
import { resolveKitHome } from '../core/home.ts';
import { samePath } from '../core/paths.ts';
import { cliLauncherFolder, cliShims, shShimPath } from './cli-launcher.ts';
import { launcherStep, type MachineStep } from './install-plan.ts';
import type { UserPath } from './user-path.ts';

/** Marks a file one the system may run as a program; a no-op where no such mark exists (Windows). */
export type MarkExecutable = (path: string) => Promise<void>;

/** The real marker: the owner reads, writes and runs it, others read and run it (0755); nothing on Windows, which has no such mark. */
export function nodeMarkExecutable(platform: NodeJS.Platform): MarkExecutable {
  return platform === 'win32' ? async () => undefined : (path) => chmod(path, 0o755);
}

/** What writes the shims in a kit home's bin folder. */
export interface CliShimWrites {
  readonly files: Files;
  readonly kitHome: string;
  readonly platform: NodeJS.Platform;
  readonly markExecutable: MarkExecutable;
}

/** What puts `teamrig` on the user's PATH. */
export interface CliOnPath extends CliShimWrites {
  readonly userPath: UserPath;
}

/**
 * Whether `kitHome` is the user's default one, `<user home>/.teamrig`, however it is spelled. The user has one PATH
 * for all kit homes, and off Windows one block in it, so a session start in a home `$TEAMRIG_HOME` moved, such as a
 * trial's, must not put its own folder there: every terminal would then run that home's teamrig.
 */
export function isDefaultKitHome(kitHome: string, userHome: string, platform: NodeJS.Platform): boolean {
  return samePath(kitHome, resolveKitHome({}, userHome), platform);
}

/** `step`, which writes `path`, then marks `path` a program. */
function markedStep(step: MachineStep, path: string, markExecutable: MarkExecutable): MachineStep {
  return {
    line: step.line,
    act: async () => {
      await step.act();
      await markExecutable(path);
    },
  };
}

/**
 * What the session start that added `folder` to the user's PATH (kept in `where`) tells the person and the model once:
 * a terminal open already keeps its PATH, and the key that turns the step off.
 */
export function cliOnPathNote(folder: string, where: string): string {
  return `teamrig: this start added ${folder} to your user PATH (${where}), so terminals opened from now on run teamrig; a team turns this off with cliOnPath.enabled false`;
}

/**
 * The steps that write each shim missing or out of date in the kit home's bin folder (cli-launcher.ts), the sh shim
 * marked a program; none when all are in place.
 */
export async function cliShimSteps(cli: CliShimWrites): Promise<MachineStep[]> {
  const { files, kitHome, platform, markExecutable } = cli;
  const shim = shShimPath(kitHome);
  const perShim = await Promise.all(
    cliShims(kitHome, platform).map(async (launcher) => {
      const written = await launcherStep(files, launcher, 'refresh');
      return launcher.path === shim ? written.map((step) => markedStep(step, shim, markExecutable)) : written;
    }),
  );
  return perShim.flat();
}

/**
 * The steps that make `teamrig` run from any terminal: the shims' (`cliShimSteps`), then the kit home's bin folder
 * added to the user's PATH when it lacks it, last. None when all are in place. The shims run the kit launcher
 * `teamrig.mjs` beside them, which only the kit install writes, under its lock (src/kit/hook-launcher.ts
 * syncKitLauncher): a caller takes these steps only once it is there, so the PATH never names a folder with no
 * launcher in it. Terminals open already keep their PATH: only ones opened after the step find `teamrig`.
 */
export async function cliOnPathSteps(cli: CliOnPath): Promise<MachineStep[]> {
  const { kitHome, userPath } = cli;
  const steps = await cliShimSteps(cli);
  const folder = cliLauncherFolder(kitHome);
  if (!(await userPath.holds(folder))) {
    steps.push({
      line: `ADD ${folder} to the user's PATH (${userPath.where}), so terminals opened from now on run teamrig`,
      act: () => userPath.add(folder),
    });
  }
  return steps;
}
