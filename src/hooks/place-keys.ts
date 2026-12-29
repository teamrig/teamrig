import { posix, win32 } from 'node:path';
import { TEMPORARY_TAIL } from '../core/files.ts';
import { aliasFormOf, nativePathOf, samePathKey, streamFileOf, type AliasForm } from './path-spelling.ts';

/**
 * How a guard that keeps a folder from a session's file tools tells that a written path lands in it by any spelling:
 * compare keys (case, slashes, trailing dots), 8.3 short names as patterns, and the real path through links. Shared by
 * the install guard (install-guard.ts) and the handover write guard (handover-write-guard.ts).
 */

/** What a key needs: the folder a relative path is read from, the platform, and the real path of an existing path. */
export interface PlaceKeyEnv {
  /** The folder a relative path is read from. */
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  /** The real path of an existing path (links and case resolved), or undefined when nothing is there. */
  readonly canonical: (path: string) => Promise<string | undefined>;
}

/** The path functions of the platform. */
export function pathsOf(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

/** Text as a pattern that matches it literally. */
export function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A path segment as a pattern: its name, or its 8.3 short name (`.teamrig` is `TEAMRI~1`, `current.json` is
 * `CURREN~1.JSO`), with the trailing dots Windows drops. Node's real path gives a short name back unchanged, so the
 * guard must know it by its form.
 */
export function segmentPattern(name: string): string {
  const stripped = name.replace(/^\.+/, '');
  const dot = name.startsWith('.') ? -1 : stripped.lastIndexOf('.');
  const base = dot > 0 ? stripped.slice(0, dot) : stripped;
  const extension = dot > 0 ? `\\.${escaped(stripped.slice(dot + 1, dot + 4))}` : '';
  return `(?:${escaped(name)}|${escaped(base.slice(0, 2))}[^\\\\/.\\s'"]*~\\d+${extension})\\.*`;
}

/** The 8.3 short extension of a name's end (`.config.toml` gives `.tom`), or '' for an end with no dot. */
export function shortExtensionOf(suffix: string): string {
  const dot = suffix.lastIndexOf('.');
  return dot === -1 ? '' : suffix.slice(dot, dot + 4);
}

/**
 * Any one segment that ends with `suffix`, as a pattern (T5542 S1, S3): its long name with the trailing dots Windows
 * drops, or any 8.3 short name with the suffix's short extension (`p.config.toml` is `PCONFI~1.TOM`), which no long
 * name's end matches. That keeps every short-named file of the extension in the folder, which is wider than needed.
 */
export function suffixPattern(suffix: string): string {
  return `(?:[^\\\\/]*${escaped(suffix)}|[^\\\\/.\\s'"]*~\\d+${escaped(shortExtensionOf(suffix))})\\.*`;
}

/**
 * The temporary copy a write of the file `name` makes beside it, as a pattern: by its long name with the trailing dots
 * Windows drops, or by an 8.3 short name (`current.json.7.1.tmp` is `CURREN~1.TMP`).
 */
export function temporaryCopyPattern(name: string): string {
  return `(?:${escaped(name)}${TEMPORARY_TAIL}|${escaped(name.replace(/^\.+/, '').slice(0, 2))}[^\\\\/.\\s'"]*~\\d+\\.tmp)\\.*`;
}

/** A path's compare key with no trailing slash, so a root (`c:/`, `/`) prefixes its children as `<key>/`. */
export function keyOf(path: string, env: Pick<PlaceKeyEnv, 'cwd' | 'platform'>): string {
  return samePathKey(nativePathOf(path, env.platform), env.cwd, env.platform).replace(/\/+$/, '');
}

/** A folder's compare key as a pattern, each segment by its name or short name: `c:/+u/+(?:\.teamrig|te…~1)`. */
export function folderKeySource(folderKey: string): string {
  const [head = '', ...rest] = folderKey.split('/');
  return [escaped(head), ...rest.map(segmentPattern)].join('/+');
}

/** The spellings a folder is reached by, as given and as its real path. */
export async function folderKeysOf(folder: string, env: PlaceKeyEnv): Promise<readonly string[]> {
  const real = await env.canonical(folder);
  const keys = [keyOf(folder, env), ...(real === undefined ? [] : [keyOf(real, env)])];
  return [...new Set(keys)];
}

/** The key of the path's real form: the real path of its deepest existing folder, with the rest as written. */
export async function realKeyOf(absolute: string, env: PlaceKeyEnv): Promise<string | undefined> {
  const paths = pathsOf(env.platform);
  const rest: string[] = [];
  let at = absolute;
  for (;;) {
    const real = await env.canonical(at);
    if (real !== undefined) {
      return keyOf(paths.join(real, ...rest), env);
    }
    const parent = paths.dirname(at);
    if (parent === at) {
      return undefined;
    }
    rest.unshift(paths.basename(at));
    at = parent;
  }
}

/**
 * A Windows device or share path a guard refuses when any segment names a guarded part, as no text ties it to one
 * file; undefined for a plain path or a stream. A stream is on one file, so it is held to it ({@link openedPathOf})
 * and a prose word that only holds a colon, such as `--note "done: C:/u/.teamrig/teams/t/x.md"`, is not refused
 * for naming the kit home's folder (T5975).
 */
export function unheldAliasOf(path: string, platform: NodeJS.Platform): AliasForm | undefined {
  const alias = platform === 'win32' ? aliasFormOf(path) : undefined;
  return alias === 'an alternate data stream' ? undefined : alias;
}

/** The path a file tool or shell word opens: on Windows a stream's file, which a guard checks as any path. */
export function openedPathOf(path: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? (streamFileOf(path) ?? path) : path;
}
