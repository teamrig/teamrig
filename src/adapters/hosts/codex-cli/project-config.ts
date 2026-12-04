import { posix, win32 } from 'node:path';
import type { HostDeps, PinnedStart, ProjectLoosening } from '../../../plugin-api/index.ts';
import { CODEX_CONFIG_FILE as CONFIG_FILE, CODEX_PROJECT_FOLDER as CONFIG_FOLDER, codexHomeOf } from './codex-home.ts';
import { tomlEntries, tomlUnreadLines, type TomlEntry } from './config-toml.ts';
import { WORKSPACE_WRITE_TABLE } from './launch-args.ts';

const HOOKS_FILE = 'hooks.json';

/** The one table a workspace-write start lets a project config hold: the start pins each of its keys with `-c`. */
const PINNED_TABLE = WORKSPACE_WRITE_TABLE;

/** The keys that pick no permission, so any restricted start lets a project config set them. */
const MODEL_KEYS = ['model', 'model_reasoning_effort'] as const;

/** The `[sandbox_workspace_write]` keys a workspace-write start pins with `-c` (`launchArgs`), by whole dotted path. */
const WORKSPACE_WRITE_KEYS = ['writable_roots', 'network_access', 'exclude_tmpdir_env_var', 'exclude_slash_tmp'].map((key) => `${PINNED_TABLE}.${key}`);

/**
 * The only keys a start under `pinned` lets a project's `.codex/config.toml` set, by whole dotted path. A trusted
 * project's file loads every key but a few Codex names, `[mcp_servers.*]` (programs started outside the sandbox),
 * inline `[hooks]` and permissions profiles among them, so the list says what may stay and refuses all else, a key
 * added in a later Codex too (security verdict T6085 F1). A sandbox or approval key yields only to a flag the start
 * passes, and the `[sandbox_workspace_write]` keys only to a workspace-write start's pins, never under `pinsInConfig`,
 * where the person's own config holds them and a project's would load over it (security verdict T6462 C2): a start
 * that leaves a part to the host's config lets the project's file set it, so its key is refused there (F4). The model
 * keys pick no permission.
 */
export function allowedProjectKeys(pinned: PinnedStart): readonly string[] {
  return [
    ...(pinned.sandbox === undefined ? [] : ['sandbox_mode']),
    ...(pinned.approval === undefined ? [] : ['approval_policy']),
    ...MODEL_KEYS,
    ...(pinned.sandbox === 'workspace-write' && !pinned.pinsInConfig ? WORKSPACE_WRITE_KEYS : []),
  ];
}

/** Whether the start may load the entry: a key on `keys` with no inline table, or the pinned table's header with its keys. */
function allowed(entry: TomlEntry, keys: readonly string[]): boolean {
  if (entry.value === undefined) return entry.path === PINNED_TABLE && keys.some((key) => key.startsWith(`${PINNED_TABLE}.`));
  return keys.includes(entry.path) && !entry.value.trimStart().startsWith('{');
}

const FIX = `remove it from the project's ${CONFIG_FOLDER}/${CONFIG_FILE}, or open the session without open.restriction`;

/**
 * A multi-line string's quotes. Inside a comment or a one-line string they open nothing for Codex but would for a
 * line reader, which then skips the lines after them, a table among them (security verdict T6085 F3). No allowed key
 * needs one, so a file holding either is refused whole, before the reader runs.
 */
const MULTI_LINE_QUOTES = ['"""', "'''"] as const;

/**
 * Why a Codex project config may loosen a start under `pinned` past its pinned keys, or undefined when it holds only
 * keys the start allows. A line the reader cannot read is refused too, as it may set a key it does not see.
 */
export function projectConfigProblem(text: string, pinned: PinnedStart): string | undefined {
  const quotes = MULTI_LINE_QUOTES.find((quote) => text.includes(quote));
  if (quotes !== undefined) {
    return `it holds ${quotes}, which may open a multi-line string that hides a key from teamrig's reader, and no key a restricted start allows needs one: ${FIX}`;
  }
  const [unread] = tomlUnreadLines(text);
  if (unread !== undefined) {
    return `its line ${unread} is one teamrig cannot read, so it may set a key a restricted start does not allow: write each key on a line of its own in the project's ${CONFIG_FOLDER}/${CONFIG_FILE}, or open the session without open.restriction`;
  }
  const keys = allowedProjectKeys(pinned);
  const found = tomlEntries(text).find((entry) => !allowed(entry, keys));
  if (found === undefined) return undefined;
  const what = found.path.startsWith('[[') ? 'an array of tables' : found.value === undefined ? `the table [${found.path}]` : found.value.trimStart().startsWith('{') ? `${found.path} as an inline table` : found.path;
  return `it sets ${what}, which this restricted start does not allow there (only ${keys.join(', ')}): ${FIX}`;
}

/** Why a Codex project hooks file loosens a restricted start: its hooks are programs Codex runs, whatever it holds. */
function hooksFileProblem(): string {
  return `it is a project hooks file, whose commands Codex runs outside the start's sandbox: remove the project's ${CONFIG_FOLDER}/${HOOKS_FILE}, or open the session without open.restriction`;
}

/**
 * The project files Codex CLI may load for a session started in a folder: `.codex/config.toml` and `.codex/hooks.json`
 * in the folder and each folder above it. Codex stops at the project's root (its `.git` by default) and loads them only
 * for a trusted project; teamrig reads up to the drive's root and trusted or not, so a marker or a trust it misreads
 * never lets one through. The person's own files in Codex's folder (`CODEX_HOME`, else `~/.codex`) are left out:
 * they are theirs, not the workspace's.
 */
export function projectLoosening(env: HostDeps['env'], platform: HostDeps['platform']): ProjectLoosening {
  const path = platform === 'win32' ? win32 : posix;
  const codexHome = codexHomeOf(env, platform);
  const same = (one: string, two: string): boolean => (platform === 'win32' ? one.toLowerCase() === two.toLowerCase() : one === two);
  return {
    files: (project, userHome) => {
      const own = path.resolve(codexHome(userHome));
      const files: string[] = [];
      for (let folder = path.resolve(project); ; folder = path.dirname(folder)) {
        const config = path.join(folder, CONFIG_FOLDER);
        if (!same(config, own)) files.push(path.join(config, CONFIG_FILE), path.join(config, HOOKS_FILE));
        if (path.dirname(folder) === folder) return files;
      }
    },
    problem: (file, text, pinned) => (path.basename(file) === HOOKS_FILE ? hooksFileProblem() : projectConfigProblem(text, pinned)),
  };
}
