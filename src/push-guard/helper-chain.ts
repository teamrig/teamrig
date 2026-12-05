import type { GitRead } from '../core/git-run.ts';

/** One `credential.helper` or `credential.<url>.helper` value, as git lists its config: key as git names it, value as set. */
export interface HelperEntry {
  readonly key: string;
  readonly value: string;
}

/** The credential helpers git in a folder would read, in the order it reads them (every scope, includes, `-c`). */
export interface HelperChain {
  readonly entries: (dir: string) => GitRead<readonly HelperEntry[]>;
}

/** A later helper that would also answer, or be handed the credential, for a URL teamrig's own helper serves. */
export interface HelperProblem {
  /** The URL prefix teamrig's helper serves, as its key names it. */
  readonly url: string;
  /** The later entry, as written: `credential.helper store`. */
  readonly by: string;
}

const PREFIX = 'credential.';
const SUFFIX = '.helper';

/**
 * Whether a helper value is the shape teamrig wires (`helperLine`, worktree/credential-helper.ts): a shell line
 * ending in its `git-credential` command. Shape only: where the program lives changes with each install.
 */
function isTeamrigLine(value: string): boolean {
  return value.startsWith('!') && value.endsWith(' git-credential');
}

/** The URL a `credential.<url>.helper` key names, or undefined for the bare `credential.helper`, which serves every URL. */
function urlOf(key: string): string | undefined {
  const lower = key.toLowerCase();
  if (lower === `${PREFIX}helper` || !lower.startsWith(PREFIX) || !lower.endsWith(SUFFIX)) {
    return undefined;
  }
  return key.slice(PREFIX.length, key.length - SUFFIX.length);
}

/** Default ports git drops when it compares URLs. */
const DEFAULT_PORTS: ReadonlyMap<string, string> = new Map([
  ['https', '443'],
  ['http', '80'],
]);

/**
 * A URL as the overlap test compares it: lowercased (so it may overlap more than git's own match, never less), its user
 * part, default port and trailing `/` dropped, and its scheme apart, since git matches a key with no scheme by host.
 */
function normalized(url: string): { readonly scheme: string | undefined; readonly rest: string } {
  const lower = url.toLowerCase();
  const split = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/.exec(lower);
  const scheme = split?.[1];
  const afterScheme = split?.[2] ?? lower;
  const slash = afterScheme.indexOf('/');
  const authority = slash === -1 ? afterScheme : afterScheme.slice(0, slash);
  const path = slash === -1 ? '' : afterScheme.slice(slash);
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  const port = scheme === undefined ? undefined : DEFAULT_PORTS.get(scheme);
  const bareHost = port !== undefined && host.endsWith(`:${port}`) ? host.slice(0, -(port.length + 1)) : host;
  return { scheme, rest: `${bareHost}${path}`.replace(/\/+$/, '') };
}

/** Whether one of two normalized places is the other or sits below it at a `/`. */
function nested(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * Whether git could apply a helper set for `later` to a URL teamrig's helper serves under `served`: the same place or
 * one below the other, a key with no scheme compared by host and path, and any `*` (git's host wildcard) taken as a
 * match, since the guard would rather refuse than miss one.
 */
function overlaps(served: string, later: string): boolean {
  if (later.includes('*')) {
    return true;
  }
  const a = normalized(served);
  const b = normalized(later);
  if (a.scheme !== undefined && b.scheme !== undefined && a.scheme !== b.scheme) {
    return false;
  }
  return nested(a.rest, b.rest);
}

/**
 * The helpers listed after teamrig's own that git would also run for a URL teamrig's helper serves (T5110): a bare
 * `credential.helper`, or one whose URL overlaps teamrig's, an empty reset included, since that drops teamrig's helper.
 * git asks each helper in order and hands the credential it gets to every one on `approve`, so a later helper is given
 * the key teamrig's helper chose. A helper before teamrig's is fine: the empty reset teamrig writes first clears it,
 * and so is the same key and value again. None when git lists no teamrig helper.
 */
export function helperChainProblems(entries: readonly HelperEntry[]): HelperProblem[] {
  const problems: HelperProblem[] = [];
  entries.forEach((entry, index) => {
    const url = urlOf(entry.key);
    if (url === undefined || !isTeamrigLine(entry.value)) {
      return;
    }
    for (const later of entries.slice(index + 1)) {
      if (later.key === entry.key && later.value === entry.value) {
        continue;
      }
      const laterUrl = urlOf(later.key);
      if (laterUrl === undefined ? later.key.toLowerCase() === `${PREFIX}helper` : overlaps(url, laterUrl)) {
        problems.push({ url, by: `${later.key} ${later.value === '' ? '""' : later.value}` });
      }
    }
  });
  return problems;
}
