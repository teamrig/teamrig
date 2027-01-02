import { isAbsolute, join, relative } from 'node:path';
import type { LockTimings, Mutex } from '../core/lock.ts';
import { CLIENT_MANIFEST } from '../exec/client-integrity.ts';
import { installKitVersion, kitVersionsFolder, settledKitInstall, type KitCopyStart, type KitInstallOutcome, type KitPorts, type KitSource } from './kit-versions.ts';

/**
 * The kit home's install lock as a session start takes it: never waited on, since a start that finds it held leaves
 * the copy to the start holding it. Its TTL outlasts a slow copy of a release (about 6 MB) to a busy disk.
 */
export const KIT_INSTALL_LOCK: LockTimings = { ttlMs: 300_000, pollMs: 50, waitMs: 0 };

/**
 * The install lock as `teamrig kit use` and `teamrig kit prune` take it: they wait up to 30 s, so a session start's
 * copy in progress delays the person's command rather than refusing it, and refuse past that.
 */
export const KIT_COMMAND_LOCK: LockTimings = { ttlMs: 300_000, pollMs: 100, waitMs: 30_000 };

/** The install lock: `<kit home>/versions.lock`, beside the folder it guards. */
export function kitInstallLockPath(kitHome: string): string {
  return join(kitHome, 'versions.lock');
}

/** The running client's own copy into the kit home: the folder it runs from, the version it is and where it came from. */
export interface KitSelfInstall extends KitPorts {
  /** The running client's root, the plugin folder holding its `dist/`; never a path an argument or the environment gave. */
  readonly clientRoot: string;
  readonly version: string;
  /** How the client reached the machine: a host's plugin cache (a session start), or a release clone (`teamrig kit install`). */
  readonly source: KitSource;
  readonly lock: Mutex;
  /** Told under the lock just before a copy starts (`KitInstall.copying`). */
  readonly copying?: (copy: KitCopyStart) => Promise<void>;
}

/** What a session start's self-copy did: skipped, or the install's outcome. */
export type KitSelfInstallOutcome =
  /** The client runs from a kit version already, or from a source tree with no integrity list (a dev run). */
  | { readonly kind: 'skipped'; readonly why: 'runs-from-kit' | 'no-integrity-list' }
  | KitInstallOutcome;

/** Whether `path` is `folder` or inside it. */
function isWithin(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Copies the running client into `versions/<version>` and names it current (kit-versions.ts), so a host whose hooks
 * run from the kit home runs this version next: at a session start, and by `teamrig kit install`. It copies only the client's own root, which is why
 * it runs with no exec guard. A client running from the kit's versions folder copies nothing: it is installed already.
 */
export async function installRunningKit(install: KitSelfInstall): Promise<KitSelfInstallOutcome> {
  return (await skippedRunningKit(install)) ?? installKitVersion({ ...install, from: install.clientRoot });
}

/** What `planRunningKit` reads: the running client and the kit home, no lock and no tree. */
export type KitSelfInstallRead = Pick<KitSelfInstall, 'files' | 'kitHome' | 'clientRoot' | 'version'>;

/** Why the running client copies nothing into the kit home, or undefined when it is a release to install. */
async function skippedRunningKit(read: KitSelfInstallRead): Promise<KitSelfInstallOutcome | undefined> {
  const { files, kitHome, clientRoot } = read;
  if (isWithin(kitVersionsFolder(kitHome), clientRoot)) {
    return { kind: 'skipped', why: 'runs-from-kit' };
  }
  if ((await files.read(join(clientRoot, CLIENT_MANIFEST))) === undefined) {
    return { kind: 'skipped', why: 'no-integrity-list' };
  }
  return undefined;
}

/** What a session start's self-install would do: settled with nothing to write, or a copy or move under the lock. */
export type KitSelfInstallPlan = { readonly kind: 'settled'; readonly outcome: KitSelfInstallOutcome } | { readonly kind: 'copy' };

/**
 * Reads, with no lock and no write, whether `installRunningKit` has work to do: a skip or an install that finds
 * everything in place is settled, its outcome the one the install would return; anything else is a copy (or a move of
 * `current`), which a session start leaves to a hidden process, as a copy of a release can outlast the start's hook.
 */
export async function planRunningKit(read: KitSelfInstallRead): Promise<KitSelfInstallPlan> {
  const outcome = (await skippedRunningKit(read)) ?? (await settledKitInstall({ ...read, from: read.clientRoot }));
  return outcome === undefined ? { kind: 'copy' } : { kind: 'settled', outcome };
}

/**
 * The session-start note of an install that left `current` elsewhere, named each time so it is never silent: a pin, or
 * an older plugin (a move from the preview channel back to stable) whose version an install never moves down to, kept
 * or past the versions kept; else undefined.
 */
export function kitSelfInstallNote(outcome: KitSelfInstallOutcome): string | undefined {
  return outcome.kind === 'pinned' || outcome.kind === 'older' || outcome.kind === 'past-window' ? asideNote(outcome) : undefined;
}

/** An install that left `current` elsewhere: a pin, a newer current, or a version past the ones kept beside it. */
export type AsideOutcome = Extract<KitSelfInstallOutcome, { readonly kind: 'pinned' | 'older' | 'past-window' }>;

/** Why `current` stays where it is after such an install, and the `teamrig kit use` line that moves it to a kept version. */
export function asideNote(outcome: AsideOutcome): string {
  switch (outcome.kind) {
    case 'pinned':
      return `teamrig pinned at ${outcome.pinned}; ${outcome.version} is installed; \`teamrig kit use --latest\` moves to it.`;
    case 'older':
      return `teamrig ${outcome.current} stays current; this plugin's ${outcome.version} is older and kept; \`teamrig kit use ${outcome.version}\` moves to it.`;
    case 'past-window':
      return `teamrig ${outcome.current} stays current; this plugin's ${outcome.version} is past the versions kept beside it, so it was not copied.`;
  }
}

/** What a session start or `teamrig kit install` says of a kept copy that failed its check and was copied again. */
export function kitRepairNote(why: string): string {
  return `a damaged kept copy was copied again: ${why}`;
}

/** Why an install copied a damaged kept copy again, or undefined for one that found it whole or copied nothing. */
export function kitRepairOf(outcome: KitSelfInstallOutcome): string | undefined {
  return 'repaired' in outcome ? outcome.repaired : undefined;
}

/**
 * The restore log's line for a copy about to start, naming a copy an earlier process stopped partway (killed, or the
 * machine shut down): the next line names its outcome, so a copy with no outcome line after it was stopped again.
 */
export function kitCopyLogLine(copy: KitCopyStart): string {
  return copy.stopped
    ? `kit: copying ${copy.version} again: a stopped copy (versions/${copy.version}.partial) was left`
    : `kit: copying ${copy.version}`;
}

/**
 * What an install changed, repaired or refused, as the restore log says it after the name of what ran it (a session
 * start's `kit:`, or a person's `kit install:`); undefined for one that did nothing. A repair is always named, even on
 * an install that left `current` as it was.
 */
export function kitInstallOutcomeText(outcome: KitSelfInstallOutcome): string | undefined {
  const why = kitRepairOf(outcome);
  const repair = why === undefined ? '' : `; ${kitRepairNote(why)}`;
  switch (outcome.kind) {
    case 'installed':
      return `${outcome.previous ?? 'none'} -> ${outcome.version}: current${repair}`;
    case 'pinned':
      return `${outcome.version} kept; current pinned at ${outcome.pinned}${repair}`;
    case 'older':
      return `${outcome.version} kept; current ${outcome.current} is newer${repair}`;
    case 'past-window':
      return `${outcome.version} not copied: past the versions kept beside current ${outcome.current}`;
    case 'current':
      return why === undefined ? undefined : `${outcome.version} current${repair}`;
    case 'refused':
      return `refused: ${outcome.why}`;
    case 'skipped':
    case 'busy':
      return undefined;
  }
}

/** The restore log's line for a session start's self-copy that changed, repaired or refused something. */
export function kitSelfInstallLogLine(outcome: KitSelfInstallOutcome): string | undefined {
  const text = kitInstallOutcomeText(outcome);
  return text === undefined ? undefined : `kit: ${text}`;
}
