import { dirname } from 'node:path';
import { errorMessage } from '../../core/guards.ts';
import type { Mutex } from '../../core/lock.ts';
import { privateFolderLine } from '../../core/private-folder.ts';
import { resolveKitHome } from '../../core/home.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { clientRootOf } from '../../exec/client-integrity.ts';
import { kitLauncherLogLine, launcherFollowing, syncKitLauncher } from '../../kit/hook-launcher.ts';
import {
  installRunningKit,
  KIT_INSTALL_LOCK,
  kitCopyLogLine,
  kitInstallLockPath,
  kitSelfInstallLogLine,
  kitSelfInstallNote,
  planRunningKit,
  type KitSelfInstallOutcome,
} from '../../kit/kit-self-install.ts';
import { KIT_PLUGIN_SOURCE } from '../../kit/kit-versions.ts';
import { restoreLogPath } from '../../restore/registry.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { fileLockOf, type FileLockRuntime } from '../file-locks.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { startOldKitSweep } from './kit-sweep.ts';

/** The command a session start runs hidden to copy the running client into the kit home (`teamrig kit self-install`). */
export const KIT_SELF_INSTALL_ARGS = ['kit', 'self-install'] as const;

/** What a start's self-install left: the note of a pinned install, and whether it made this version current. */
export interface KitVersionTracked {
  readonly note: string | undefined;
  readonly installed: boolean;
}

type KitSelfInstallRuntime = FileLockRuntime & Pick<CliRuntime, 'env' | 'userHome' | 'installMark' | 'privateFolder' | 'launcherFiles' | 'kitTree' | 'processes' | 'self' | 'out'>;

/** Appends one line to the restore log, where the person and the drift check read a session start's kit changes. */
type Logged = (line: string) => Promise<void>;

function restoreLogged(runtime: Pick<CliRuntime, 'files' | 'clock'>, kitHome: string): Logged {
  return (line) => runtime.files.append(restoreLogPath(kitHome), `${new Date(runtime.clock.now()).toISOString()} ${line}\n`);
}

/**
 * The kit home's install lock as a start takes it, never waited on, with the install's read-only mark lifted while held
 * and the launcher's speed cache seeded before it is set again. Its module loads only when a start changes the
 * install: the session-start hook loads this command, and its start stays under the hooks' file ceiling (T6807).
 */
function kitStartLock(runtime: KitSelfInstallRuntime, kitHome: string, logged: Logged): Mutex {
  return {
    run: async <T>(task: () => Promise<T>): Promise<T> => {
      const { kitInstallMutex } = await import('../../kit/speed-cache-seed.ts');
      const lock = kitInstallMutex(fileLockOf(runtime, kitInstallLockPath(kitHome), KIT_INSTALL_LOCK), runtime.installMark, runtime.launcherFiles, kitHome, (error) =>
        logged(`${errorMessage(error)}; the next session start sets it again`),
      );
      return lock.run(task);
    },
  };
}

/** Logs the install's outcome and the kit launcher's sync, which follows the version current names; returns the start's note. */
async function reported(outcome: KitSelfInstallOutcome, launcher: Promise<string | undefined>, logged: Logged): Promise<KitVersionTracked> {
  const line = kitSelfInstallLogLine(outcome);
  if (line !== undefined) {
    await logged(line);
  }
  const launcherLine = await launcher;
  if (launcherLine !== undefined) {
    await logged(launcherLine);
  }
  return { note: kitSelfInstallNote(outcome), installed: outcome.kind === 'installed' };
}

/**
 * A session start's part of the self-install (src/kit/kit-self-install.ts): it reads, with no lock and no write,
 * whether the running client is in the kit home already; settled, it logs what the install would and syncs the kit
 * launcher, as before. Anything to copy or move goes to `teamrig kit self-install`, started hidden and never waited on:
 * a release is about 1,500 files, and a copy the host kills at its hook timeout would stop partway with no line
 * logged (#3399). Only a child that did not start is logged here; the child logs its own copy. A failure of any step
 * is logged as `kit: failed: <why>`, never thrown, as a tracker must never hold up a turn.
 */
export async function trackKitSelfInstall(runtime: KitSelfInstallRuntime, kitHome: string): Promise<KitVersionTracked> {
  const logged = restoreLogged(runtime, kitHome);
  const skipped: KitVersionTracked = { note: undefined, installed: false };
  try {
    // First, before any write creates the kit home with the umask's mode (T7239); a home an older teamrig left open heals here.
    const privateLine = privateFolderLine(await runtime.privateFolder.ensure(kitHome));
    if (privateLine !== undefined) {
      await logged(`kit: ${privateLine}`);
    }
    const plan = await planRunningKit({ files: runtime.files, kitHome, clientRoot: clientRootOf(runtime.self.script), version: KIT_VERSION });
    if (plan.kind === 'settled') {
      const launcher = syncKitLauncher(runtime.files, kitHome, kitStartLock(runtime, kitHome, logged)).then(kitLauncherLogLine);
      return await reported(plan.outcome, launcher, logged);
    }
    const started = await runtime.processes.startHidden({
      command: runtime.self.node,
      args: [runtime.self.script, ...KIT_SELF_INSTALL_ARGS],
      // Node's own folder, never the kit home: Windows refuses removing a folder a process runs in (T5882).
      cwd: dirname(runtime.self.node),
      env: runtime.env,
    });
    if (started.kind !== 'started') {
      await logged(`kit: failed: the copy of ${KIT_VERSION} did not start: ${started.kind === 'missing' ? 'node was not found' : started.error}`);
    }
    return skipped;
  } catch (error) {
    await logged(`kit: failed: ${errorMessage(error)}`).catch(() => undefined);
    return skipped;
  }
}

/**
 * `teamrig kit self-install`: internal; what a session start runs hidden when the running client is missing from the
 * kit home, damaged there or not yet current (`trackKitSelfInstall`). Under the kit home's install lock, never waited
 * on (a start holding it does the same copy), it copies the running client into `versions/<v>`, names it current
 * unless a pin or a newer version holds it, and makes the kit launcher the current version's; it logs the copy's start
 * (naming a copy an earlier process stopped partway), its outcome, the launcher's change and any failure to the
 * restore log, and starts the old-version sweep once this version is current. It copies only the client's own root,
 * so it runs with no exec guard and writes no settings.
 */
export async function kitSelfInstall(args: ParsedArgs, runtime: KitSelfInstallRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const logged = restoreLogged(runtime, kitHome);
  try {
    const lock = kitStartLock(runtime, kitHome, logged);
    const following = launcherFollowing(lock, runtime.files, kitHome);
    const outcome = await installRunningKit({
      files: runtime.files,
      tree: runtime.kitTree,
      kitHome,
      clientRoot: clientRootOf(runtime.self.script),
      version: KIT_VERSION,
      source: KIT_PLUGIN_SOURCE,
      lock: following.lock,
      copying: (copy) => logged(kitCopyLogLine(copy)),
    });
    const launcher = Promise.resolve(following.synced() ?? syncKitLauncher(runtime.files, kitHome, lock)).then(kitLauncherLogLine);
    const { installed } = await reported(outcome, launcher, logged);
    await startOldKitSweep(runtime, kitHome, installed);
    runtime.out.stdout(`${outcome.kind === 'refused' ? 'FAILED' : 'DONE'} kit self-install of ${KIT_VERSION}: ${outcome.kind}`);
    return outcome.kind === 'refused' ? EXIT.failed : EXIT.ok;
  } catch (error) {
    await logged(`kit: failed: ${errorMessage(error)}`);
    runtime.out.stdout(`FAILED kit self-install of ${KIT_VERSION}: ${errorMessage(error)}`);
    return EXIT.failed;
  }
}
