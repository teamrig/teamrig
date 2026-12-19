/**
 * teamrig's handlers in the person's own Antigravity CLI hooks file, `~/.gemini/config/hooks.json`.
 *
 * Antigravity loads named top-level hook groups from `hooks.json`, so teamrig keeps all of its handlers under the
 * `teamrig` key and leaves every other group in the file untouched. Each handler runs `node` and the kit launcher with
 * its entry and event words, as `antigravityHooksFile` writes it; older plugin-folder lines share the same handler
 * identity so moving them to the kit launcher counts as a change. `kit uninstall` removes only handlers in `teamrig`
 * whose line runs its own kit home's launcher, leaving another kit home's lines and older plugin-folder lines intact
 * (T6321).
 */

import { posix, win32 } from 'node:path';
import {
  isRecord,
  skippedUserHookLine,
  userHooksCounts,
  type HookLauncher,
  type HostDeps,
  type HostUserHooks,
  type JsonRecord,
  type UserHooksAnswer,
} from '../../../plugin-api/index.ts';
import { antigravityHooksFile, type HookShell } from './hooks-file.ts';
import { hostPaths } from './paths.ts';

const GROUP_NAME = 'teamrig';
const HOOKS_FILE = 'hooks.json';
/** A group's own switch: agy runs none of the group's handlers when it is false, as the person sets it in /hooks. */
const ENABLED_KEY = 'enabled';
/** Told on every merge while the person keeps the group off, so the guards being off is never silent. */
const GROUP_OFF =
  `every handler: the ${GROUP_NAME} group is off ("${ENABLED_KEY}": false, as set in /hooks) and is kept so, ` +
  `so none of teamrig's guards run in Antigravity until it is set back to true`;
/**
 * agy's App and IDE read the same `~/.gemini/config/hooks.json` as the CLI (agy's hooks.md), so teamrig's handlers
 * run in their agent sessions too.
 */
const AFTER_WRITE: readonly string[] = [
  "Antigravity's App and IDE read this hooks file too, so teamrig's hooks also run in their agent sessions; start a new Antigravity session to load them",
  'They run teamrig through its kit launcher, which names no version: a teamrig update leaves them as they are.',
];

const SH_PLAIN = /[A-Za-z0-9_@%+=:,./-]/u;
const CMD_PLAIN = /[A-Za-z0-9_+:./\\-]/u;
const TRAILING_BACKSLASHES = /\\+$/u;

/**
 * The words of a command line as `shWord` writes them: plain characters, `'...'` quoting and `\'` between quotes.
 * Undefined for any other line.
 */
function shWords(line: string): readonly string[] | undefined {
  const words: string[] = [];
  let word = '';
  let index = 0;
  while (index < line.length) {
    const character = line.charAt(index);
    if (character === ' ') {
      if (word === '') return undefined;
      words.push(word);
      word = '';
      index += 1;
    } else if (character === "'") {
      const end = line.indexOf("'", index + 1);
      if (end === -1) return undefined;
      word += line.slice(index + 1, end);
      index = end + 1;
    } else if (character === '\\' && line.charAt(index + 1) === "'") {
      word += "'";
      index += 2;
    } else if (SH_PLAIN.test(character)) {
      word += character;
      index += 1;
    } else {
      return undefined;
    }
  }
  if (word === '') return undefined;
  words.push(word);
  return words;
}

/**
 * The words of a command line as `cmdWord` writes them: plain characters or `"..."` quoting with doubled trailing
 * backslashes before the closing quote. Undefined for any other line.
 */
function cmdWords(line: string): readonly string[] | undefined {
  const words: string[] = [];
  let word = '';
  let index = 0;
  while (index < line.length) {
    const character = line.charAt(index);
    if (character === ' ') {
      if (word === '') return undefined;
      words.push(word);
      word = '';
      index += 1;
    } else if (character === '"') {
      if (word !== '') return undefined;
      const end = line.indexOf('"', index + 1);
      if (end === -1) return undefined;
      if (end + 1 < line.length && line.charAt(end + 1) !== ' ') return undefined;
      const raw = line.slice(index + 1, end);
      const trailing = TRAILING_BACKSLASHES.exec(raw)?.[0] ?? '';
      if (trailing.length % 2 !== 0) return undefined;
      word = trailing.length === 0 ? raw : raw.slice(0, raw.length - trailing.length / 2);
      index = end + 1;
    } else if (CMD_PLAIN.test(character)) {
      word += character;
      index += 1;
    } else {
      return undefined;
    }
  }
  if (word === '') return undefined;
  words.push(word);
  return words;
}

function commandWords(line: string, shell: HookShell): readonly string[] | undefined {
  return shell === 'cmd' ? cmdWords(line) : shWords(line);
}

/** A path's last part, by either separator: a Windows line names the launcher with backslashes. */
function lastPart(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/** Which of teamrig's lines an edit takes for its own. */
interface Taken {
  readonly launcher: HookLauncher;
  /** Whether a launcher-form line naming this script is taken. */
  readonly runs: (script: string) => boolean;
  /** Whether a plugin-folder-form line, which names no kit home, is taken. */
  readonly folderForm: boolean;
}

/** A merge takes every kit home's lines and the plugin-folder form so upgrading counts as changed. */
function takenByMerge(launcher: HookLauncher): Taken {
  return { launcher, runs: (script) => lastPart(script) === lastPart(launcher.path), folderForm: true };
}

/** A removal takes only the lines running this launcher, its path read as `path` compares one. */
function takenByRemoval(launcher: HookLauncher, platform: HostDeps['platform']): Taken {
  const key = platform === 'win32' ? (at: string) => win32.normalize(at).toLowerCase() : (at: string) => posix.normalize(at);
  const own = key(launcher.path);
  return { launcher, runs: (script) => key(script) === own, folderForm: false };
}

interface TeamrigLine {
  /** The launcher's word for the entry script the line runs. */
  readonly entry: string;
  /** The CLI's words, from `hook` on. */
  readonly rest: readonly string[];
}

/**
 * The entry and the CLI's words of a line's words past `node`: `<launcher> <entry flag> <entry> <event flag> <event>
 * <words>` in the launcher form, `<folder>/<entry script> <words>` in the plugin-folder form; undefined for any other.
 */
function teamrigLine(words: readonly string[], taken: Taken): TeamrigLine | undefined {
  const { launcher } = taken;
  const [script, ...after] = words;
  if (script === undefined) return undefined;
  if (lastPart(script) === lastPart(launcher.path)) {
    const [entryFlag, entry, eventFlag, event, ...rest] = after;
    const known = entry !== undefined && [...launcher.entries.values()].includes(entry);
    const ours = entryFlag === launcher.entryFlag && eventFlag === launcher.eventFlag && event !== undefined && known;
    return ours && taken.runs(script) ? { entry, rest } : undefined;
  }
  if (!taken.folderForm) return undefined;
  const normalized = script.replaceAll('\\', '/');
  const below = [...launcher.entries].find(([path]) => normalized.endsWith(`/${path}`));
  return below === undefined ? undefined : { entry: below[1], rest: after };
}

/** The handler's identity when the edit takes it: its event, matcher, entry and words; undefined for any other. */
function teamrigKey(event: string, matcher: string | null, handler: unknown, shell: HookShell, taken: Taken): string | undefined {
  if (!isRecord(handler) || typeof handler['command'] !== 'string') return undefined;
  const words = commandWords(handler['command'], shell);
  if (words === undefined || words[0] !== 'node') return undefined;
  const line = teamrigLine(words.slice(1), taken);
  if (line === undefined || line.rest[0] !== 'hook') return undefined;
  return JSON.stringify([event, matcher, line.entry, ...line.rest]);
}

/** The person's own `enabled: false` on teamrig's group, kept through a merge; empty when the group is on. */
function personSwitch(existing: unknown): JsonRecord {
  return isRecord(existing) && existing[ENABLED_KEY] === false ? { [ENABLED_KEY]: false } : {};
}

function collectHandlers(group: unknown, shell: HookShell, taken: Taken): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  if (!isRecord(group)) return found;
  for (const [event, value] of Object.entries(group)) {
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      if (!isRecord(entry)) continue;
      if (Array.isArray(entry['hooks'])) {
        const matcher = typeof entry['matcher'] === 'string' ? entry['matcher'] : null;
        for (const handler of entry['hooks']) addHandler(found, event, matcher, handler, shell, taken);
      } else {
        addHandler(found, event, null, entry, shell, taken);
      }
    }
  }
  return found;
}

function addHandler(found: Map<string, string>, event: string, matcher: string | null, handler: unknown, shell: HookShell, taken: Taken): void {
  if (!isRecord(handler) || typeof handler['command'] !== 'string') return;
  const base = teamrigKey(event, matcher, handler, shell, taken) ?? JSON.stringify([event, matcher, handler['command']]);
  let key = base;
  for (let repeat = 2; found.has(key); repeat += 1) key = `${base}#${repeat}`;
  found.set(key, JSON.stringify(handler));
}

function merged(current: JsonRecord, source: unknown, launcher: HookLauncher, shell: HookShell): UserHooksAnswer {
  const existing = current[GROUP_NAME];
  if (existing !== undefined && !isRecord(existing)) {
    return { ok: false, problem: 'the Antigravity hooks file has a non-object teamrig group' };
  }
  const built = antigravityHooksFile(source, { launcher, shell, groupName: GROUP_NAME });
  if (!built.ok) {
    return { ok: false, problem: `teamrig's hooks file cannot be written for Antigravity: ${built.reason}` };
  }
  const taken = takenByMerge(launcher);
  const kept = personSwitch(existing);
  const nextGroup = { ...kept, ...built.file[GROUP_NAME] };
  const counts = userHooksCounts(collectHandlers(existing, shell, taken), collectHandlers(nextGroup, shell, taken));
  const same = counts.inserted + counts.changed + counts.removed === 0;
  const off = ENABLED_KEY in kept ? [GROUP_OFF] : [];
  return {
    ok: true,
    value: {
      file: same ? undefined : { ...current, [GROUP_NAME]: nextGroup },
      counts,
      skipped: [...off, ...built.skipped.map(skippedUserHookLine)],
    },
  };
}

interface FilteredEntries {
  readonly kept: readonly unknown[];
  readonly removed: number;
}

/** Filters an event's flat handlers or matcher groups, taking out only handlers matching `taken`. */
function filterEventEntries(event: string, entries: readonly unknown[], shell: HookShell, taken: Taken): FilteredEntries {
  const kept: unknown[] = [];
  let removedCount = 0;
  for (const entry of entries) {
    if (isRecord(entry) && Array.isArray(entry['hooks'])) {
      const matcher = typeof entry['matcher'] === 'string' ? entry['matcher'] : null;
      const remaining = entry['hooks'].filter((handler) => teamrigKey(event, matcher, handler, shell, taken) === undefined);
      const dropped = entry['hooks'].length - remaining.length;
      removedCount += dropped;
      if (dropped === 0) kept.push(entry);
      else if (remaining.length > 0) kept.push({ ...entry, hooks: remaining });
    } else if (teamrigKey(event, null, entry, shell, taken) !== undefined) {
      removedCount += 1;
    } else {
      kept.push(entry);
    }
  }
  return { kept, removed: removedCount };
}

/** The person's file with only the handlers in `teamrig` running `launcher` taken out: what `kit uninstall` writes. */
function removed(current: JsonRecord, launcher: HookLauncher, platform: HostDeps['platform'], shell: HookShell): UserHooksAnswer {
  const existing = current[GROUP_NAME];
  if (existing === undefined) {
    return { ok: true, value: { file: undefined, counts: { inserted: 0, unchanged: 0, changed: 0, removed: 0 }, skipped: [] } };
  }
  if (!isRecord(existing)) {
    return { ok: false, problem: 'the Antigravity hooks file has a non-object teamrig group' };
  }
  const taken = takenByRemoval(launcher, platform);
  const nextGroup: Record<string, unknown> = {};
  let removedCount = 0;
  let remainingEvents = 0;
  for (const [key, value] of Object.entries(existing)) {
    if (!Array.isArray(value)) {
      nextGroup[key] = value;
      continue;
    }
    const filtered = filterEventEntries(key, value, shell, taken);
    removedCount += filtered.removed;
    if (filtered.kept.length > 0 || value.length === 0) {
      nextGroup[key] = filtered.kept;
      if (filtered.kept.length > 0) remainingEvents += 1;
    }
  }
  const counts = { inserted: 0, unchanged: 0, changed: 0, removed: removedCount };
  if (removedCount === 0) {
    return { ok: true, value: { file: undefined, counts, skipped: [] } };
  }
  const rest = Object.fromEntries(Object.entries(current).filter(([key]) => key !== GROUP_NAME));
  const file = remainingEvents > 0 ? { ...rest, [GROUP_NAME]: nextGroup } : rest;
  return { ok: true, value: { file, counts, skipped: [] } };
}

/** The Antigravity CLI port of the person's hooks file (`~/.gemini/config/hooks.json`). */
export function antigravityUserHooks(platform: HostDeps['platform']): HostUserHooks {
  const path = platform === 'win32' ? win32 : posix;
  const paths = hostPaths(platform);
  const shell: HookShell = platform === 'win32' ? 'cmd' : 'sh';
  return {
    host: 'antigravity-cli',
    file: (userHome) => path.join(paths.home(userHome), HOOKS_FILE),
    // The plugin folder is never written: an Antigravity line runs the kit launcher, so a run that names none is refused.
    merge: (current, source, _pluginRoot, launcher) => {
      if (launcher === undefined) {
        return { ok: false, problem: "teamrig's Antigravity hooks run from the kit launcher, and this run names none" };
      }
      return merged(current, source, launcher, shell);
    },
    kitLauncher: {
      remove: (current, launcher) => removed(current, launcher, platform, shell),
    },
    afterWrite: AFTER_WRITE,
    configLines: [],
    // agy reads only GEMINI.md and AGENTS.md in a folder, with no setting naming other files (T6158).
    instructionsAtStart: true,
  };
}
