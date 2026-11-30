import { posix, win32 } from 'node:path';
import type { HostDeps, ProjectLoosening } from '../../../plugin-api/index.ts';
import { codexHomeOf } from './codex-home.ts';
import { tomlEntries, tomlUnreadLines, type TomlEntry } from './config-toml.ts';

const CONFIG_FOLDER = '.codex';
const CONFIG_FILE = 'config.toml';
const HOOKS_FILE = 'hooks.json';

/** The one table a restricted start lets a project config hold: the start pins each of its keys with `-c`. */
const PINNED_TABLE = 'sandbox_workspace_write';

/**
 * The only keys a restricted start lets a project's `.codex/config.toml` set, by whole dotted path. A trusted project's
 * file loads every key but a few Codex names, `[mcp_servers.*]` (programs started outside the sandbox), inline
 * `[hooks]` and permissions profiles among them, so the list says what may stay and refuses all else, a key added in a
 * later Codex too (security verdict T6085 F1). The sandbox and approval keys yield to the start's own flags, the four
 * `[sandbox_workspace_write]` keys to its `-c` pins (`launchArgs`), and the model and effort keys pick no permission.
 */
const ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'sandbox_mode',
  'approval_policy',
  'model',
  'model_reasoning_effort',
  `${PINNED_TABLE}.writable_roots`,
  `${PINNED_TABLE}.network_access`,
  `${PINNED_TABLE}.exclude_tmpdir_env_var`,
  `${PINNED_TABLE}.exclude_slash_tmp`,
]);

/** Whether a restricted start may load the entry: a key on the list with no inline table, or the pinned table's header. */
function allowed(entry: TomlEntry): boolean {
  if (entry.value === undefined) return entry.path === PINNED_TABLE;
  return ALLOWED_KEYS.has(entry.path) && !entry.value.trimStart().startsWith('{');
}

const FIX = `remove it from the project's ${CONFIG_FOLDER}/${CONFIG_FILE}, or open the session without open.restriction`;

/**
 * A multi-line string's quotes. Inside a comment or a one-line string they open nothing for Codex but would for a
 * line reader, which then skips the lines after them, a table among them (security verdict T6085 F3). No allowed key
 * needs one, so a file holding either is refused whole, before the reader runs.
 */
const MULTI_LINE_QUOTES = ['"""', "'''"] as const;

/**
 * Why a Codex project config may loosen a restricted start past its pinned keys, or undefined when it holds only keys
 * the start allows. A line the reader cannot read is refused too, as it may set a key it does not see.
 */
export function projectConfigProblem(text: string): string | undefined {
  const quotes = MULTI_LINE_QUOTES.find((quote) => text.includes(quote));
  if (quotes !== undefined) {
    return `it holds ${quotes}, which may open a multi-line string that hides a key from teamrig's reader, and no key a restricted start allows needs one: ${FIX}`;
  }
  const [unread] = tomlUnreadLines(text);
  if (unread !== undefined) {
    return `its line ${unread} is one teamrig cannot read, so it may set a key a restricted start does not allow: write each key on a line of its own in the project's ${CONFIG_FOLDER}/${CONFIG_FILE}, or open the session without open.restriction`;
  }
  const found = tomlEntries(text).find((entry) => !allowed(entry));
  if (found === undefined) return undefined;
  const what = found.path.startsWith('[[') ? 'an array of tables' : found.value === undefined ? `the table [${found.path}]` : found.value.trimStart().startsWith('{') ? `${found.path} as an inline table` : found.path;
  return `it sets ${what}, which a restricted start does not allow there (only ${[...ALLOWED_KEYS].join(', ')}): ${FIX}`;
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
    problem: (file, text) => (path.basename(file) === HOOKS_FILE ? hooksFileProblem() : projectConfigProblem(text)),
  };
}
