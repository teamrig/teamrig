import { posix, win32 } from 'node:path';
import type { ConfigPinChange, ConfigPinRestored, ConfigPins, ConfigPinsRestore, ConfigPinsWrite, HostDeps, PinnedStart } from '../../../plugin-api/index.ts';
import { CODEX_CONFIG_FILE, codexHomeOf } from './codex-home.ts';
import { tomlEntries, tomlUnreadLines, withKeyValue, withoutKey, type TomlEntry } from './config-toml.ts';
import { WORKSPACE_WRITE_TABLE } from './launch-args.ts';

/** The root key that picks a profile, whose own tables Codex loads over the root ones. */
const PROFILE_KEY = 'profile';

/** Quotes that may open a multi-line string, which could hide a line from teamrig's line reader. */
const MULTI_LINE_QUOTES = ['"""', "'''"] as const;

/** A TOML value as written after `=`, with an optional trailing comment. */
function valueIs(written: string, value: RegExp): boolean {
  return new RegExp(`^\\s*(?:${value.source})\\s*(?:#.*)?$`, 'u').test(written);
}

/** One `[sandbox_workspace_write]` key a workspace-write start pins: its word, the value the pin writes, and what reads as it. */
interface PinnedKey {
  readonly key: string;
  readonly written: string;
  readonly reads: RegExp;
}

/**
 * Each `[sandbox_workspace_write]` key `launchArgs` pins under workspace-write, and the value the pin gives it for a
 * start whose network is `network`: no write root past the workspace, neither temp folder, the network as the start
 * sets it (see `workspaceWriteArgs`).
 */
function pinnedKeys(network: boolean | undefined): readonly PinnedKey[] {
  const on = String(network === true);
  return [
    { key: 'writable_roots', written: '[]', reads: /\[\s*\]/u },
    { key: 'network_access', written: on, reads: new RegExp(on, 'u') },
    { key: 'exclude_tmpdir_env_var', written: 'true', reads: /true/u },
    { key: 'exclude_slash_tmp', written: 'true', reads: /true/u },
  ];
}

/** Each pinned key's whole path and what reads as its pin. */
function pinnedValues(network: boolean | undefined): ReadonlyMap<string, RegExp> {
  return new Map(pinnedKeys(network).map(({ key, reads }) => [`${WORKSPACE_WRITE_TABLE}.${key}`, reads]));
}

/** The text after `=` of the first line setting `path` in `entries`, undefined when none does. */
function valueOf(entries: readonly TomlEntry[], path: string): string | undefined {
  return entries.find((entry) => entry.path === path && entry.value !== undefined)?.value?.trim();
}

/** Where teamrig's line editor stops: what in `text` it cannot read whole, or that loads other tables over the root's. */
function unwritable(text: string): string | undefined {
  const by = `set the [${WORKSPACE_WRITE_TABLE}] keys by hand, or leave them to each start's pins`;
  if (MULTI_LINE_QUOTES.some((quote) => text.includes(quote))) {
    return `it holds a multi-line string, which may hide a line from teamrig's line reader: ${by}`;
  }
  const unread = tomlUnreadLines(text);
  if (unread.length > 0) {
    return `line ${unread.join(', ')} cannot be read line by line (such as a list spanning lines): ${by}`;
  }
  if (tomlEntries(text).some((entry) => entry.path === PROFILE_KEY && entry.value !== undefined)) {
    return `it sets a root profile, whose own tables Codex loads over the root ones, so the root keys may not be the ones a session gets: ${by}`;
  }
  return undefined;
}

/**
 * A Codex `config.toml`'s `text` (undefined for none) set to hold a workspace-write start's pins, read back with
 * `codexHoldsPins` so a file it cannot make hold them is refused, never half-written: each of the four keys set to the
 * pin's value where it reads otherwise, every other line kept. Refused for a start under another sandbox, a file the
 * strict reader cannot read whole, a root profile, an inline table, and a table holding another key or one twice.
 */
export function codexWritePins(text: string | undefined, pinned: PinnedStart): ConfigPinsWrite {
  if (pinned.sandbox !== 'workspace-write') {
    return { ok: false, problem: `a start under sandbox ${pinned.sandbox ?? 'unset'} takes no [${WORKSPACE_WRITE_TABLE}] pins` };
  }
  const own = text ?? '';
  const why = unwritable(own);
  if (why !== undefined) return { ok: false, problem: why };
  let next = own;
  const changes: ConfigPinChange[] = [];
  for (const { key, written, reads } of pinnedKeys(pinned.network)) {
    const path = `${WORKSPACE_WRITE_TABLE}.${key}`;
    const old = valueOf(tomlEntries(next), path);
    const edit = withKeyValue(next, WORKSPACE_WRITE_TABLE, key, written, (current) => valueIs(current, reads));
    if (!edit.ok) return edit;
    if (edit.text !== undefined) {
      changes.push({ key: path, old, new: written });
      next = edit.text;
    }
  }
  if (!codexHoldsPins(next, pinned)) {
    const pinnedPaths = pinnedValues(pinned.network);
    const others = tomlEntries(next).filter((entry) => inTable(entry) && entry.path !== WORKSPACE_WRITE_TABLE && !pinnedPaths.has(entry.path));
    const what = others.length > 0 ? `also sets ${[...new Set(others.map((entry) => entry.path))].join(', ')}` : 'sets a pinned key twice';
    return { ok: false, problem: `[${WORKSPACE_WRITE_TABLE}] ${what}, so a session would still pass its pins: take it out by hand` };
  }
  return { ok: true, text: changes.length === 0 ? undefined : next, changes };
}

/** Each key `codexWritePins` may set, by its whole path: the network's value aside, the same four for every start. */
const PINNED_PATHS: ReadonlySet<string> = new Set(pinnedValues(undefined).keys());

/** A line break, which no value `codexWritePins` writes or reads holds: in a recorded value it would add lines. */
const LINE_BREAK = /[\r\n]/u;

/** The value of the line setting `path` in `text`, its comment left out; undefined when no line sets it. */
function currentOf(text: string, path: string): string | undefined {
  return valueOf(tomlEntries(text), path)?.replace(/\s*#.*$/u, '');
}

/**
 * Why a recorded change cannot be put back: a key outside the four pins, or a value holding a line break. The install
 * record sits outside the host's guarded files, so a change it names is checked as outside input (security verdict
 * T7191 F1 a): only what `codexWritePins` could have recorded is ever written.
 */
function unrestorable(change: ConfigPinChange): string | undefined {
  if (!PINNED_PATHS.has(change.key)) return `${change.key} is no [${WORKSPACE_WRITE_TABLE}] key teamrig install sets`;
  if ([change.old, change.new].some((value) => value !== undefined && LINE_BREAK.test(value))) {
    return `the recorded value of ${change.key} holds a line break, which no value teamrig install writes does`;
  }
  return undefined;
}

/**
 * Whether `after` reads whole and sets every line `before` does, in order and to the same value, but for the keys in
 * `put`, each of which now reads as its old value or is gone: a restore that changed anything else is refused.
 */
function onlyPutBack(before: string, after: string, put: readonly ConfigPinRestored[]): boolean {
  if (MULTI_LINE_QUOTES.some((quote) => after.includes(quote)) || tomlUnreadLines(after).length > 0) return false;
  const changed = new Set(put.map(({ key }) => key));
  const rest = (text: string): string => JSON.stringify(tomlEntries(text).filter((entry) => !changed.has(entry.path)));
  return rest(before) === rest(after) && put.every(({ key, to }) => currentOf(after, key) === to);
}

/**
 * A Codex `config.toml`'s `text` with each change `codexWritePins` made put back where the key still reads as it set
 * it: the old value written again, a key it added taken out, each named in `put`. A key the person set otherwise
 * since, or took out when it had a value before, stays and is named. A change naming another key or a value with a
 * line break is refused before anything is changed, and so is a result that changes any other line.
 */
export function codexRestorePins(text: string, changes: readonly ConfigPinChange[]): ConfigPinsRestore {
  for (const change of changes) {
    const problem = unrestorable(change);
    if (problem !== undefined) return { ok: false, problem };
  }
  let next = text;
  const kept: string[] = [];
  const put: ConfigPinRestored[] = [];
  for (const change of changes) {
    const current = currentOf(next, change.key);
    // Already as it was before install: nothing to put back, and nothing the person changed to name.
    if (current === change.old) continue;
    if (current !== change.new) {
      kept.push(change.key);
      continue;
    }
    const key = change.key.slice(WORKSPACE_WRITE_TABLE.length + 1);
    const { old } = change;
    const edit = old === undefined ? withoutKey(next, WORKSPACE_WRITE_TABLE, key) : withKeyValue(next, WORKSPACE_WRITE_TABLE, key, old, () => false);
    if (!edit.ok) return edit;
    next = edit.text ?? next;
    put.push({ key: change.key, from: current, to: old });
  }
  if (!onlyPutBack(text, next, put)) {
    return { ok: false, problem: `putting back ${put.map(({ key }) => key).join(', ')} would change other lines too: set them back by hand` };
  }
  return { ok: true, text: next === text ? undefined : next, kept, put };
}

/** Whether `entry` sits in the workspace-write table or is it: its header, one of its keys, or a table under it. */
function inTable(entry: TomlEntry): boolean {
  return entry.path === WORKSPACE_WRITE_TABLE || entry.path.startsWith(`${WORKSPACE_WRITE_TABLE}.`);
}

/**
 * Whether a Codex `config.toml`'s `text` gives a start under `pinned` each `[sandbox_workspace_write]` setting its pins
 * would, read strictly so a doubt keeps the pins (security verdict T6462 C1): a workspace-write start only; no
 * multi-line quotes and no line the reader cannot read; no root `profile`, whose tables would load over the root's; and
 * the table holding exactly the four pinned keys, each once with the pin's value, with no inline table, sub-table or
 * other key in it.
 */
export function codexHoldsPins(text: string, pinned: PinnedStart): boolean {
  if (pinned.sandbox !== 'workspace-write') return false;
  if (MULTI_LINE_QUOTES.some((quote) => text.includes(quote)) || tomlUnreadLines(text).length > 0) return false;
  const entries = tomlEntries(text);
  if (entries.some((entry) => entry.path === PROFILE_KEY && entry.value !== undefined)) return false;
  const wanted = pinnedValues(pinned.network);
  const seen = new Set<string>();
  for (const entry of entries.filter(inTable)) {
    if (entry.value === undefined) {
      if (entry.path !== WORKSPACE_WRITE_TABLE) return false;
      continue;
    }
    const value = wanted.get(entry.path);
    if (value === undefined || seen.has(entry.path) || !valueIs(entry.value, value)) return false;
    seen.add(entry.path);
  }
  return seen.size === wanted.size;
}

/**
 * The person's own Codex `config.toml` (in `CODEX_HOME`, else `~/.codex`) as the place a workspace-write start's pins
 * may already sit: each `-c` a start passes runs the Codex TUI outside the shared server `codex queue` reaches (T6195),
 * so a person who holds the four `[sandbox_workspace_write]` settings there keeps the wake. The settings change every
 * one of the person's Codex sessions, so holding them is their choice: a start only reads the file, and `teamrig
 * install` writes it only under its preview and the person's yes (security condition T6953 C6).
 */
export function codexConfigPins(env: HostDeps['env'], platform: HostDeps['platform']): ConfigPins {
  const path = platform === 'win32' ? win32 : posix;
  const home = codexHomeOf(env, platform);
  return {
    ownFile: (userHome) => path.join(home(userHome), CODEX_CONFIG_FILE),
    holds: codexHoldsPins,
    write: codexWritePins,
    restore: codexRestorePins,
  };
}
