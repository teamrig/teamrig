import { posix, win32 } from 'node:path';
import type { JsonRecord } from '../../core/guards.ts';

/** How many of teamrig's handlers a merge adds, keeps as they were, rewrites and takes out. */
export interface UserHooksCounts {
  readonly inserted: number;
  readonly unchanged: number;
  readonly changed: number;
  readonly removed: number;
}

/** A merged hooks file, or none when the file already reads this way. */
export interface UserHooksPlan {
  /** The file to write; undefined when nothing changes. */
  readonly file: JsonRecord | undefined;
  readonly counts: UserHooksCounts;
  /** Each of teamrig's handlers the host cannot run, with why: told to the person, never dropped silently. */
  readonly skipped: readonly string[];
}

/** A plan, or why the file as it is cannot be merged: a problem the core words as a refusal. */
export type UserHooksAnswer = { readonly ok: true; readonly value: UserHooksPlan } | { readonly ok: false; readonly problem: string };

/** A config file's new text, undefined when it already reads so, or why the file as it is cannot be edited. */
export type ConfigLinesAnswer = { readonly ok: true; readonly text: string | undefined } | { readonly ok: false; readonly problem: string };

/**
 * A setting teamrig's hooks need in the host's own config file to guard every call, such as a host's interactive
 * shells off: set by `setup hooks` with the hooks, every other line of the file kept as it was.
 */
export interface HostConfigLines {
  /** The config file the host reads for the person whose home folder is `userHome`. */
  file(userHome: string): string;
  /** The setting as the person reads it in the file, such as `[features] unified_exec_tty = false`. */
  readonly setting: string;
  /** The file's text (`current`, empty when there is none) with the setting in. */
  merge(current: string): ConfigLinesAnswer;
}

/**
 * Config files of one kind in a folder, as many as the person keeps, each layered over the host's main config, such
 * as Codex CLI's `<name>.config.toml` profiles: `setup hooks` edits each existing one the setting needs, and creates
 * none.
 */
export interface HostConfigFileSet {
  /** The folder the files are in, for the person whose home folder is `userHome`. */
  folder(userHome: string): string;
  /** Whether a file in the folder, by its name, is one of the set. */
  holds(name: string): boolean;
  /**
   * The end every file of the set has, such as `.config.toml`: the install guard keeps each name in the folder that
   * ends so (T5542), as it cannot ask `holds` of a glob.
   */
  readonly suffix: string;
  /** The setting as the person reads it in each file, such as `[features] unified_exec_tty = false where set`. */
  readonly setting: string;
  /** One file's text with the setting in, or undefined when it already reads so. */
  merge(current: string): ConfigLinesAnswer;
}

/**
 * The kit launcher a host's hook line may run in place of a plugin folder (T5278 design D): `<kit home>/bin/teamrig.mjs`,
 * which checks the current kit version before it runs a line of it. A line naming it holds no version, so the host's
 * trust in it outlives every update. The core gives its path and the words it reads; an adapter only writes them.
 */
export interface HookLauncher {
  /** The launcher's absolute path. */
  readonly path: string;
  /** The flag naming the entry script, read and taken off by the launcher before the CLI's words. */
  readonly entryFlag: string;
  /** The flag naming the host event, which sets the exit a failed check ends with. */
  readonly eventFlag: string;
  /** The launcher's word for each entry script, by the script's path below the plugin root (`dist/cli/main.js`). */
  readonly entries: ReadonlyMap<string, string>;
}

/** A host's lines that run the kit launcher: what `kit uninstall` does to them before the launcher goes. */
export interface KitLauncherLines {
  /**
   * The person's hooks file (`current`) with each of teamrig's handlers whose line runs `launcher` taken out, the
   * person's own, another kit home's and an older release's plugin-folder lines kept as they are (T6321): a scratch
   * kit home's uninstall never touches the real one's lines. The plan's file is undefined when it holds none, and its
   * counts give each one taken out as removed.
   */
  remove(current: JsonRecord, launcher: HookLauncher): UserHooksAnswer;
}

/**
 * The person's own hooks file of a host that loads no plugin's hooks: teamrig's handlers go in beside the person's
 * own, which stay as they are. The core reads and writes the file and keeps the old one; this port only says where
 * the file is and how its content changes.
 */
export interface HostUserHooks {
  /** The host's short name, in its backups' names; `setup hooks --host` takes it beside the adapter id. */
  readonly host: string;
  /** The hooks file the host reads for the person whose home folder is `userHome`, in every project. */
  file(userHome: string): string;
  /**
   * Merges teamrig's hooks file (`source`, as the plugin ships it, parsed) into the person's (`current`, empty when
   * there is none), with the plugin installed at `pluginRoot`: teamrig's earlier handlers are replaced, the person's
   * kept. A host whose lines run the kit launcher (`kitLauncher`) writes `launcher` in place of the plugin folder,
   * and refuses when it is not given; a host that runs from the plugin folder leaves it unread. `node` is the absolute
   * Node.js path the run started with, for a host whose generated files must start it (OpenCode's plugin).
   */
  merge(current: JsonRecord, source: unknown, pluginRoot: string, launcher?: HookLauncher, node?: string): UserHooksAnswer;
  /**
   * Set when the host's lines run the kit launcher, so `setup hooks` refuses until the kit home can run them and
   * `kit uninstall` takes them out before it removes the launcher; left out for a host whose lines name the plugin
   * folder, so an adapter written before this field stays as it was.
   */
  readonly kitLauncher?: KitLauncherLines;
  /** What the person must do after a write before the host runs the new handlers, one line each. */
  readonly afterWrite: readonly string[];
  /** The settings the hooks need in the host's config files, written with them; empty when they need none. */
  readonly configLines: readonly HostConfigLines[];
  /**
   * The sets of config files the hooks need the setting in as well, such as named profiles a host layers over its
   * main config; none when left out, so an adapter written before this field stays as it was.
   */
  readonly configFileSets?: readonly HostConfigFileSet[];
  /**
   * The settings that make the host read, in each folder, the instruction files the team's other hosts read there
   * (`names`, plain file names, in the team's order), after its own: so one rules file a project
   * keeps reaches every host the team runs (T5577). The core gives the names, from each other host's paths port; the
   * adapter only says how its host is told, and leaves out the names it reads already. Written by `setup hooks` with
   * the hooks. Left out, or empty, for a host that reads them natively or has no such setting.
   */
  instructionLines?(names: readonly string[]): readonly HostConfigLines[];
  /**
   * Set for a host that reads only its own instruction files and has no setting naming others (no `instructionLines`
   * can tell it): its session-start hook then shows the session the files the team's other hosts read in the session's
   * folder, so one rules file a project keeps still reaches it (T6158). Left out for a host that reads them itself,
   * natively, by an import its own file holds, or by `instructionLines`.
   */
  readonly instructionsAtStart?: true;
}

/** A handler from teamrig's hooks file that a host cannot run. */
export interface SkippedUserHook {
  readonly event: string;
  readonly matcher?: string;
  readonly words: readonly string[];
  readonly reason: string;
}

/** Counts inserted, unchanged, changed, and removed handlers between two keyed maps of JSON-encoded handlers. */
export function userHooksCounts(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): UserHooksCounts {
  let inserted = 0;
  let unchanged = 0;
  let changed = 0;
  for (const [key, handler] of after) {
    const old = before.get(key);
    if (old === undefined) inserted += 1;
    else if (old === handler) unchanged += 1;
    else changed += 1;
  }
  const removed = [...before.keys()].filter((key) => !after.has(key)).length;
  return { inserted, unchanged, changed, removed };
}

/** Formats a skipped handler for `setup hooks` output. */
export function skippedUserHookLine(skipped: SkippedUserHook): string {
  const where = skipped.matcher === undefined ? skipped.event : `${skipped.event} (${skipped.matcher})`;
  return `${where}: ${skipped.words.join(' ')}: ${skipped.reason}`;
}

/** A path's last part, by either separator: a Windows line names the launcher with backslashes. */
function lastPart(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/** Which of teamrig's hook lines an edit (merge or removal) takes for its own. */
export interface Taken {
  readonly launcher: HookLauncher;
  /** Whether a launcher-form line naming this script is taken. */
  readonly runs: (script: string) => boolean;
  /** Whether a plugin-folder-form line, which names no kit home, is taken. */
  readonly folderForm: boolean;
}

/** A merge takes every kit home's lines and the plugin-folder form: one teamrig writes the person's file. */
export function takenByMerge(launcher: HookLauncher): Taken {
  return { launcher, runs: (script) => lastPart(script) === lastPart(launcher.path), folderForm: true };
}

/** A removal takes only the lines running this launcher, its path compared with platform normalization. */
export function takenByRemoval(launcher: HookLauncher, platform: NodeJS.Platform): Taken {
  const key = platform === 'win32' ? (at: string) => win32.normalize(at).toLowerCase() : (at: string) => posix.normalize(at);
  const own = key(launcher.path);
  return { launcher, runs: (script) => key(script) === own, folderForm: false };
}

export interface TeamrigLine {
  /** The launcher's word for the entry script the line runs. */
  readonly entry: string;
  /** The CLI's words, from `hook` on. */
  readonly rest: readonly string[];
}

/**
 * The entry and the CLI's words of a hook command's words past `node`:
 * `<launcher> <entry flag> <entry> <event flag> <event> <words>` in the launcher form, or
 * `<folder>/<entry script> <words>` in the plugin-folder form (either slash normalized); undefined for any other.
 */
export function teamrigLine(words: readonly string[], taken: Taken): TeamrigLine | undefined {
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
