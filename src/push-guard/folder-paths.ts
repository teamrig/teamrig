import * as nodePath from 'node:path';
import type { ShellWord } from './tokenizer.ts';

/**
 * How a path a shell line names becomes a folder or file of the host: relative, home, drive and share paths, and Git
 * Bash's `/c/x`. It loads no other module when it runs, as the CLI's start reads it through the secret guard's paths.
 */

/**
 * Where a `cd` target leads from `current`; `~` is the home folder. A path with a drive letter resolves by
 * Windows rules on every host (see {@link pathRules}), any other by `host`'s, the host's own unless a test
 * names another. Undefined when `current` is unknown and the target is relative.
 *
 * A target is resolved from `current` even when absolute: a Windows path rooted without a drive (`\x`, `/c/x` in
 * PowerShell) is on the current folder's drive, which resolving it alone would take from the guard process's own
 * folder instead (another drive, or none on a POSIX host).
 */
export function resolveDir(current: string | undefined, target: string, home: string, host: nodePath.PlatformPath = nodePath): string | undefined {
  const expanded = startsAtHome(target) ? pathRules(host, home).join(home, target.slice(1)) : target;
  const rules = pathRules(host, current, expanded);
  if (current !== undefined) {
    return rules.resolve(current, expanded);
  }
  return rules.isAbsolute(expanded) ? rules.resolve(expanded) : undefined;
}

/** Whether a path is the home folder `~`, or starts there. */
export function startsAtHome(path: string): boolean {
  return /^~(?:$|[\\/])/.test(path);
}

/** A Bash path as Windows names it on a Windows host (whose home names a drive): Git Bash's `/c/x` is `C:/x`; any other path as it is. */
export function bashDrivePath(path: string, home: string): string {
  const drive = /^[A-Za-z]:/.test(home) ? /^\/([A-Za-z])(\/|$)/.exec(path) : null;
  return drive === null ? path : `${(drive[1] ?? '').toUpperCase()}:/${path.slice(drive[0].length)}`;
}

/**
 * An argument as Git Bash hands it to a Windows program such as git: MSYS turns a word naming `/c/x`, or an option's
 * `=/c/x` value, into `C:/x`, so `git -C /c/x push` runs in `C:\x` (T2764). A word only known when it runs stays as it is.
 */
export function bashNativeWord(word: ShellWord, home: string): ShellWord {
  if (word.dynamic) {
    return word;
  }
  const option = /^(--?[\w-]+=)(.*)$/s.exec(word.text);
  const text = option === null ? bashDrivePath(word.text, home) : `${option[1] ?? ''}${bashDrivePath(option[2] ?? '', home)}`;
  return text === word.text ? word : { text, dynamic: false };
}

/** `dir` resolved and normalised, so a folder the line never leaves compares equal to one it returns to. */
export function absoluteDir(dir: string, host: nodePath.PlatformPath = nodePath): string {
  return pathRules(host, dir).resolve(dir);
}

/** The drive letter a Windows path names, lower case, if any. */
export function driveOf(path: string | undefined): string | undefined {
  return /^([A-Za-z]):/.exec(path ?? '')?.[1]?.toLowerCase();
}

/**
 * The rules that resolve `paths`: Windows rules when any of them names a drive or a `\\` share or device root, since
 * only Windows writes one (so `cd /d D:\x` leads to `D:\x` on every host, and a file in the `\\host\share\` that
 * `cd //host/share` reached from a drive stays in it rather than under the guard's own folder), and the host's
 * rules otherwise.
 */
function pathRules(host: nodePath.PlatformPath, ...paths: readonly (string | undefined)[]): nodePath.PlatformPath {
  return paths.some((path) => driveOf(path) !== undefined || path?.startsWith('\\\\') === true) ? nodePath.win32 : host;
}
