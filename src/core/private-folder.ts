import { chmod, mkdir, stat } from 'node:fs/promises';
import { errorCode } from './guards.ts';

/**
 * What making a folder the user's alone did (T7239): `created` it user-only, `tightened` one the user owns that others
 * could read (`from` its old permission bits), left one already `private`, or left one another account owns, which
 * only a person can move. `not-posix` where the platform has no POSIX modes: on Windows a folder under the user's
 * profile inherits an access list of the user, SYSTEM and Administrators, which the folder-privacy judge already passes.
 */
export type PrivateFolderOutcome =
  | { readonly kind: 'created'; readonly path: string }
  | { readonly kind: 'tightened'; readonly path: string; readonly from: number }
  | { readonly kind: 'private'; readonly path: string }
  | { readonly kind: 'not-owned'; readonly path: string; readonly uid: number }
  | { readonly kind: 'not-posix'; readonly path: string };

/**
 * What making a folder private did, with the line a kit command prints for it. The port hands the line over so its
 * callers on the session-start hook path import this module as types only: that hook's load ceiling has no room for it.
 */
export interface PrivateFolderReport {
  readonly outcome: PrivateFolderOutcome;
  /** The line to print or log, or undefined when it did nothing worth telling. */
  readonly line: string | undefined;
  /** Whether it wrote to the disk: created the folder or changed its mode. */
  readonly wrote: boolean;
}

/** Makes a folder the user's alone: creates it so, or tightens one the user owns, and reports what it did. */
export interface PrivateFolder {
  ensure(path: string): Promise<PrivateFolderReport>;
}

/** The steps that make a folder private, before their outcome is reported. */
export interface FolderPrivacy {
  ensure(path: string): Promise<PrivateFolderOutcome>;
}

/** The owner's bits alone: the user lists, reads and writes it; no group and no other account does. */
export const PRIVATE_FOLDER_MODE = 0o700;

/** The group's and every other account's bits. */
const SHARED_BITS = 0o077;

/** The permission bits a folder's mode carries, without its file-type bits. */
const PERMISSION_BITS = 0o777;

/** A folder's owner and mode, as POSIX stat gives them. */
export interface PosixFolderStat {
  readonly mode: number;
  readonly uid: number;
}

/** The POSIX steps `posixPrivateFolder` takes. */
export interface PosixFolderOps {
  /** The folder's owner and mode, following a link; undefined when nothing is there. Throws when a file is in the way. */
  stat(path: string): Promise<PosixFolderStat | undefined>;
  /** Creates the folder and the folders above it with `mode`, which the process's umask may still narrow. */
  makeFolder(path: string, mode: number): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  /** The user's uid. */
  readonly uid: number;
}

/**
 * POSIX: a missing folder is created 0700, set again after the create because a umask can only narrow it; one the user
 * owns with a group or other bit is set to 0700, so a kit home a teamrig before T7239 left 0755 under the usual umask 022
 * heals at the next start; one another account owns is left as it is, since only that account or root may change it.
 */
export function posixPrivateFolder(ops: PosixFolderOps): FolderPrivacy {
  return {
    async ensure(path) {
      const found = await ops.stat(path);
      if (found === undefined) {
        await ops.makeFolder(path, PRIVATE_FOLDER_MODE);
        await ops.chmod(path, PRIVATE_FOLDER_MODE);
        return { kind: 'created', path };
      }
      if (found.uid !== ops.uid) {
        return { kind: 'not-owned', path, uid: found.uid };
      }
      if ((found.mode & SHARED_BITS) === 0) {
        return { kind: 'private', path };
      }
      await ops.chmod(path, PRIVATE_FOLDER_MODE);
      return { kind: 'tightened', path, from: found.mode & PERMISSION_BITS };
    },
  };
}

/** A private folder that reports each outcome of `privacy`. */
export function reportedPrivateFolder(privacy: FolderPrivacy): PrivateFolder {
  return { ensure: async (path) => privateFolderReport(await privacy.ensure(path)) };
}

/** Where no POSIX modes exist: nothing to set. */
export const NO_POSIX_MODES: PrivateFolder = reportedPrivateFolder({ ensure: async (path) => ({ kind: 'not-posix', path }) });

/** A folder's stat, or undefined when nothing is there; throws when something other than a folder is. */
async function folderStatOf(path: string): Promise<PosixFolderStat | undefined> {
  try {
    const found = await stat(path);
    if (!found.isDirectory()) {
      throw new Error(`${path} is not a folder`);
    }
    return { mode: found.mode, uid: found.uid };
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

/** The real filesystem's folder steps for the user `uid`. */
export function nodeFolderOps(uid: number): PosixFolderOps {
  return {
    stat: folderStatOf,
    makeFolder: async (path, mode) => {
      await mkdir(path, { recursive: true, mode });
    },
    chmod,
    uid,
  };
}

/** The real filesystem: POSIX modes where the platform gives a user id, nothing on Windows. */
export function nodePrivateFolder(platform: NodeJS.Platform, uid: number | undefined): PrivateFolder {
  if (platform === 'win32' || uid === undefined) {
    return NO_POSIX_MODES;
  }
  return reportedPrivateFolder(posixPrivateFolder(nodeFolderOps(uid)));
}

/** The octal text of permission bits, `755`. */
export function modeText(mode: number): string {
  return (mode & PERMISSION_BITS).toString(8).padStart(3, '0');
}

/** Whether ensuring the folder wrote to the disk: it created the folder or changed its mode. */
export function privateFolderWrote(outcome: PrivateFolderOutcome): boolean {
  return outcome.kind === 'created' || outcome.kind === 'tightened';
}

/**
 * The line a kit command prints and a session start logs for what it did to the kit home, or undefined when it did
 * nothing worth telling.
 */
export function privateFolderLine(outcome: PrivateFolderOutcome): string | undefined {
  switch (outcome.kind) {
    case 'created':
      return `created the kit home ${outcome.path} as ${modeText(PRIVATE_FOLDER_MODE)}, so only your account reads it`;
    case 'tightened':
      return `tightened the kit home ${outcome.path} from ${modeText(outcome.from)} to ${modeText(PRIVATE_FOLDER_MODE)}, so only your account reads it`;
    case 'not-owned':
      return `the kit home ${outcome.path} belongs to uid ${outcome.uid}, not to you, so teamrig left its mode as it is: move the kit home to a folder your own account owns`;
    case 'private':
    case 'not-posix':
      return undefined;
  }
}

/** An outcome with its line and whether it wrote. */
export function privateFolderReport(outcome: PrivateFolderOutcome): PrivateFolderReport {
  return { outcome, line: privateFolderLine(outcome), wrote: privateFolderWrote(outcome) };
}
