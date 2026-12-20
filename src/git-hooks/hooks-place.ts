import { chmod, lstat, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { retryUnanswered, type GitRunner } from '../core/git-run.ts';

/**
 * Where `teamrig install` may put its block of hook lines for one repository (T7021, security condition T6953 C3): the
 * `hooks` folder of the repository's common git folder, which every worktree of it shares, so a worktree path never
 * gets a folder of its own git does not read. A repository whose `core.hooksPath` points git elsewhere (husky or a
 * team's own folder) is the person's to change, so install prints the lines there and writes nothing.
 */
export type HooksPlace =
  | { readonly kind: 'git'; readonly dir: string }
  | { readonly kind: 'elsewhere'; readonly dir: string }
  | { readonly kind: 'unreadable'; readonly reason: string };

/**
 * The git and file reads the install's git hooks step takes. A hook script's mode is read and set apart from its
 * text: the kit's file writes go through a temporary file renamed over the old one, which leaves a new file's mode, so
 * the step puts the script's own mode (or 0755 for a new one) back after each write.
 */
export interface GitHooks {
  /** Where the repository `dir` is in runs its hook scripts; a promise, so the CLI start can load this port at first use. */
  place(dir: string): Promise<HooksPlace>;
  /** The permission bits of the file at `path`; undefined when it cannot be read. */
  mode(path: string): Promise<number | undefined>;
  /** Sets the permission bits of the file at `path`; false when they could not be set. */
  setMode(path: string, mode: number): Promise<boolean>;
  /** Whether the path is a symbolic link (not followed): a write would put a file with a copy of its target there. */
  isLink(path: string): Promise<boolean>;
}

/** The mode a new hook script gets: git runs only a script its owner may execute. */
export const NEW_SCRIPT_MODE = 0o755;

/** `git config --get` exits 1 for a key no config sets. */
const UNSET = 1;

/** The permission bits of a file's mode. */
const PERMISSION_BITS = 0o7777;

function failure(args: readonly string[], status: number | null, stderr: string, unanswered: string | undefined): string {
  return `git ${args.join(' ')} ${unanswered ?? `exited ${String(status)}${stderr.trim() === '' ? '' : `: ${stderr.trim()}`}`}`;
}

/** The hooks place of the repository `dir` is in, read with `run`; each query asked again once when git stalled. */
export function hooksPlaceOf(run: GitRunner, dir: string): HooksPlace {
  const ask = retryUnanswered(run);
  const hooksPathArgs = ['config', '--get', 'core.hooksPath'];
  const hooksPath = ask(dir, hooksPathArgs);
  if (hooksPath.status === 0) {
    // --git-path prints the folder git runs hooks from, a relative core.hooksPath already taken from the top folder.
    const pathArgs = ['rev-parse', '--git-path', 'hooks'];
    const path = ask(dir, pathArgs);
    const printed = path.stdout.trim();
    return path.status === 0 && printed !== '' ? { kind: 'elsewhere', dir: resolve(dir, printed) } : { kind: 'unreadable', reason: failure(pathArgs, path.status, path.stderr, path.unanswered) };
  }
  if (hooksPath.status !== UNSET || hooksPath.unanswered !== undefined) {
    return { kind: 'unreadable', reason: failure(hooksPathArgs, hooksPath.status, hooksPath.stderr, hooksPath.unanswered) };
  }
  const commonArgs = ['rev-parse', '--git-common-dir'];
  const common = ask(dir, commonArgs);
  const printed = common.stdout.trim();
  return common.status === 0 && printed !== '' ? { kind: 'git', dir: join(resolve(dir, printed), 'hooks') } : { kind: 'unreadable', reason: failure(commonArgs, common.status, common.stderr, common.unanswered) };
}

/** The git hooks reads over the git CLI `run` and the machine's files. */
export function gitHooksOf(run: GitRunner): GitHooks {
  return {
    place: (dir) => Promise.resolve(hooksPlaceOf(run, dir)),
    mode: async (path) => {
      try {
        return (await stat(path)).mode & PERMISSION_BITS;
      } catch {
        return undefined;
      }
    },
    setMode: async (path, mode) => {
      try {
        await chmod(path, mode);
        return true;
      } catch {
        return false;
      }
    },
    isLink: async (path) => {
      try {
        return (await lstat(path)).isSymbolicLink();
      } catch {
        return false;
      }
    },
  };
}
