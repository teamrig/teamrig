import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { LockBusyError, type Mutex } from '../core/lock.ts';
import { checkClient } from '../exec/client-integrity.ts';
import type { HookLauncher } from '../ports/host/index.ts';
import { cliLauncherPath, KIT_LAUNCHER_FILE } from '../restore/cli-launcher.ts';
import { readKitCurrent, kitVersionFolder } from './kit-versions.ts';
import { ENTRY_FLAG, EVENT_FLAG, LAUNCHER_ENTRIES } from './launcher.ts';

/**
 * The kit launcher as a host's hook line names it (T5278 design D, section 6): `<kit home>/bin/teamrig.mjs`, the
 * words it reads, and its word for each entry script, so an adapter writes a line the launcher reads with no copy of
 * its rules.
 */
export function hookLauncher(kitHome: string): HookLauncher {
  return {
    path: cliLauncherPath(kitHome),
    entryFlag: ENTRY_FLAG,
    eventFlag: EVENT_FLAG,
    entries: new Map([...LAUNCHER_ENTRIES].map(([word, script]) => [script, word])),
  };
}

/**
 * Why the kit home cannot run a hook line yet, or undefined when it can: no version is current, the current one's
 * files differ from its integrity list, or the launcher is missing or not the one that version ships. The launcher
 * blocks every guard event of a kit it cannot run, so a host whose lines name it before then would refuse every tool
 * call.
 */
export async function hookLauncherProblem(files: Pick<Files, 'read'>, kitHome: string): Promise<string | undefined> {
  const current = await readKitCurrent(files, kitHome);
  const start = 'start one teamrig session or run the teamrig install script again, either of which copies teamrig there, or run teamrig kit use <version>';
  if (current === undefined) {
    return `no teamrig version is current in the kit home ${kitHome}: ${start}`;
  }
  const folder = kitVersionFolder(kitHome, current.version);
  const check = await checkClient(folder, files);
  if (check.kind !== 'intact') {
    return `teamrig ${current.version} in the kit home differs from its integrity list: ${start}`;
  }
  const path = cliLauncherPath(kitHome);
  const shipped = await files.read(join(folder, KIT_LAUNCHER_FILE));
  const written = await files.read(path);
  if (written === undefined || written !== shipped) {
    return `the kit launcher ${path} is ${written === undefined ? 'missing' : `not the one teamrig ${current.version} ships`}: ${start}`;
  }
  return undefined;
}

/** What `syncKitLauncher` did to `<kit home>/bin/teamrig.mjs`. */
export type KitLauncherSync =
  | { readonly kind: 'written' | 'unchanged'; readonly path: string; readonly version: string }
  | { readonly kind: 'missing'; readonly why: string }
  | { readonly kind: 'busy' };

/**
 * Makes `<kit home>/bin/teamrig.mjs` the launcher the current version ships, the copy `hookLauncherProblem` holds a
 * hook line to. It runs under `lock`, the kit install lock with the install mark lifted, so the launcher changes only
 * with the version it follows, and copies only from a current copy whose files match its integrity list, so a damaged
 * or edited copy never reaches the launcher every hook line runs (design #2617, security Y5). A launcher already equal
 * to the one the current version ships is left with no lock taken: on Windows each locked run lifts and sets the
 * install mark across every kept version, too slow for every session start. Busy while another process holds the
 * lock; names what is missing when no version is current, its copy is not intact, or it ships no launcher.
 */
export async function syncKitLauncher(files: Pick<Files, 'read' | 'write'>, kitHome: string, lock: Mutex): Promise<KitLauncherSync> {
  const settled = await launcherSettled(files, kitHome);
  if (settled !== undefined) {
    return settled;
  }
  try {
    return await lock.run(() => launcherSynced(files, kitHome));
  } catch (error) {
    if (error instanceof LockBusyError) {
      return { kind: 'busy' };
    }
    throw error;
  }
}

/** The install lock that also syncs the launcher in each run it holds, and what the last such run's sync did. */
export interface LauncherFollowingLock {
  readonly lock: Mutex;
  /** The sync of the last run under `lock`, or undefined while none ran. */
  readonly synced: () => KitLauncherSync | undefined;
}

/**
 * Wraps the install lock so each run under it ends with the launcher sync, still holding it: a session start's install
 * and the launcher it moves take one lift and set of the install mark, not two (each on Windows a PowerShell run over
 * every kept version). An install that changed nothing takes no run, so `synced` stays undefined and the caller syncs
 * with `syncKitLauncher`, which then reads the launcher as it is with no lock.
 */
export function launcherFollowing(lock: Mutex, files: Pick<Files, 'read' | 'write'>, kitHome: string): LauncherFollowingLock {
  let last: KitLauncherSync | undefined;
  return {
    lock: {
      run: <T>(task: () => Promise<T>): Promise<T> =>
        lock.run(async () => {
          const result = await task();
          last = await launcherSynced(files, kitHome);
          return result;
        }),
    },
    synced: () => last,
  };
}

/** The restore log line a session start writes for a launcher sync that changed it or could not; none when it was current. */
export function kitLauncherLogLine(sync: KitLauncherSync): string | undefined {
  switch (sync.kind) {
    case 'written':
      return `kit: wrote the kit launcher ${sync.path} of teamrig ${sync.version}`;
    case 'missing':
      return `kit: the kit launcher is not written: ${sync.why}; the next session start tries again`;
    case 'busy':
      return 'kit: the kit launcher is not written: another process holds the install lock; the next session start tries again';
    case 'unchanged':
      return undefined;
  }
}

/**
 * What a sync would do, read with no lock, when it would change nothing: unchanged when the launcher equals the one the
 * current version ships, missing when no version is current. Undefined otherwise, so the sync goes under the lock,
 * which checks the copy before writing from it.
 */
async function launcherSettled(files: Pick<Files, 'read'>, kitHome: string): Promise<KitLauncherSync | undefined> {
  const current = await readKitCurrent(files, kitHome);
  if (current === undefined) {
    return { kind: 'missing', why: `no teamrig version is current in the kit home ${kitHome}` };
  }
  const shipped = await files.read(join(kitVersionFolder(kitHome, current.version), KIT_LAUNCHER_FILE));
  const path = cliLauncherPath(kitHome);
  return shipped !== undefined && (await files.read(path)) === shipped ? { kind: 'unchanged', path, version: current.version } : undefined;
}

async function launcherSynced(files: Pick<Files, 'read' | 'write'>, kitHome: string): Promise<KitLauncherSync> {
  const current = await readKitCurrent(files, kitHome);
  if (current === undefined) {
    return { kind: 'missing', why: `no teamrig version is current in the kit home ${kitHome}` };
  }
  const folder = kitVersionFolder(kitHome, current.version);
  const check = await checkClient(folder, files);
  if (check.kind !== 'intact') {
    return { kind: 'missing', why: `teamrig ${current.version} in the kit home differs from its integrity list` };
  }
  const shipped = await files.read(join(folder, KIT_LAUNCHER_FILE));
  if (shipped === undefined) {
    return { kind: 'missing', why: `teamrig ${current.version} in the kit home ships no ${KIT_LAUNCHER_FILE}` };
  }
  const path = cliLauncherPath(kitHome);
  if ((await files.read(path)) === shipped) {
    return { kind: 'unchanged', path, version: current.version };
  }
  await files.write(path, shipped);
  return { kind: 'written', path, version: current.version };
}
