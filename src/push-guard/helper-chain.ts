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
 * Every `%XX` escape decoded, as git's URL normalisation decodes the ones it may: decoding the rest too can only make
 * two places overlap where git would not, never miss one it would match.
 */
function percentDecoded(text: string): string {
  return text.replace(/%([0-9a-f]{2})/gi, (_escape, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

/**
 * A host with its port as git compares it: the port's leading zeros dropped, and dropped whole when it is empty or the
 * scheme's default.
 */
function hostWithPort(host: string, scheme: string | undefined): string {
  const split = /^(.*):(\d*)$/.exec(host);
  if (split === null) {
    return host;
  }
  const port = (split[2] ?? '').replace(/^0+(?=\d)/, '');
  const name = split[1] ?? '';
  return port === '' || (scheme !== undefined && DEFAULT_PORTS.get(scheme) === port) ? name : `${name}:${port}`;
}

/**
 * A URL as the overlap test compares it: lowercased and its `%XX` escapes decoded (so it may overlap more than git's own
 * match, never less), its user part, default port, port zeros and trailing `/` dropped, and its scheme apart, since git
 * matches a key with no scheme by host.
 */
function normalized(url: string): { readonly scheme: string | undefined; readonly rest: string } {
  const lower = percentDecoded(url).toLowerCase();
  const split = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/.exec(lower);
  const scheme = split?.[1];
  const afterScheme = split?.[2] ?? lower;
  const slash = afterScheme.indexOf('/');
  const authority = slash === -1 ? afterScheme : afterScheme.slice(0, slash);
  const path = slash === -1 ? '' : afterScheme.slice(slash);
  const host = hostWithPort(authority.slice(authority.lastIndexOf('@') + 1), scheme);
  return { scheme, rest: `${host}${path}`.replace(/\/+$/, '') };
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

/** Whether git applies a helper entry to a URL teamrig's helper serves: a bare `credential.helper`, or an overlapping URL's. */
function appliesTo(served: string, entry: HelperEntry): boolean {
  const url = urlOf(entry.key);
  return url === undefined ? entry.key.toLowerCase() === `${PREFIX}helper` : overlaps(served, url);
}

/** An entry as a problem names it: `credential.helper store`, an empty value as `""`. */
function written(entry: HelperEntry): string {
  return `${entry.key} ${entry.value === '' ? '""' : entry.value}`;
}

/**
 * The helpers git would run for a URL teamrig's helper serves (T5110), found by replaying git's list in order, as git
 * builds it: each entry that applies to the URL joins the list, and an empty one resets it. git asks each helper of the
 * list in turn and hands the credential it gets to every one on `approve`, so any helper left beside teamrig's, before
 * or after it, is given the key teamrig's helper chose: each is named, and so is the reset that drops teamrig's own. The
 * first teamrig-shaped line left is taken as teamrig's, and the same key and value again is no other helper. None when
 * git lists no teamrig helper.
 */
export function helperChainProblems(entries: readonly HelperEntry[]): HelperProblem[] {
  const served = new Set<string>();
  for (const entry of entries) {
    const url = urlOf(entry.key);
    if (url !== undefined && isTeamrigLine(entry.value)) {
      served.add(url);
    }
  }
  return [...served].flatMap((url) => problemsFor(url, entries));
}

/** The problems git's list for one URL teamrig's helper serves holds once replayed (see `helperChainProblems`). */
function problemsFor(url: string, entries: readonly HelperEntry[]): HelperProblem[] {
  const isOwn = (entry: HelperEntry): boolean => isTeamrigLine(entry.value) && urlOf(entry.key) === url;
  let list: HelperEntry[] = [];
  // The last reset that dropped teamrig's line; the one teamrig writes first drops none and clears what came before.
  let dropped: HelperEntry | undefined;
  for (const entry of entries.filter((listed) => appliesTo(url, listed))) {
    if (entry.value === '') {
      dropped = list.some(isOwn) ? entry : dropped;
      list = [];
    } else {
      list.push(entry);
    }
  }
  const own = list.find(isOwn);
  if (own === undefined) {
    return dropped === undefined ? [] : [{ url, by: written(dropped) }];
  }
  return list.filter((kept) => kept.key !== own.key || kept.value !== own.value).map((kept) => ({ url, by: written(kept) }));
}
