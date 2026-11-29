import { posix, win32 } from 'node:path';
import type { HostDeps, ProjectLoosening } from '../../../plugin-api/index.ts';
import { codexHomeOf } from './codex-home.ts';
import { tomlEntries, type TomlEntry } from './config-toml.ts';

const CONFIG_FOLDER = '.codex';
const CONFIG_FILE = 'config.toml';

/**
 * The key words that choose or define a permissions profile, which sets the sandbox's write roots and carve-outs in
 * its own key set: `default_permissions` picks one, a `[permissions.<name>]` table defines one. `launchArgs` pins the
 * `[sandbox_workspace_write]` keys only, and a root `default_permissions` profile dropped the `.codex` and `.git`
 * carve-outs in the T5982 probe, so a project file holding either is refused (security verdict T6079 E4).
 */
const PROFILE_WORDS: ReadonlySet<string> = new Set(['default_permissions', 'permissions']);

/** The words of a dotted path, as `tomlEntries` joins them. */
function wordsOf(path: string): readonly string[] {
  return path.split('.');
}

/**
 * Whether the entry may set a permissions profile: a path word names one, or an inline table's text names one, as
 * its keys are not lines of their own (`profiles = { x = { default_permissions = "y" } }`). A string value that only
 * mentions the word fails closed too.
 */
function setsProfile(entry: TomlEntry): boolean {
  if (wordsOf(entry.path).some((word) => PROFILE_WORDS.has(word))) return true;
  return entry.value !== undefined && entry.value.trimStart().startsWith('{') && entry.value.includes('permissions');
}

/** Why a Codex project config loosens a restricted start past its pinned keys, or undefined when it does not. */
export function projectConfigProblem(text: string): string | undefined {
  const found = tomlEntries(text).find(setsProfile);
  if (found === undefined) return undefined;
  return `it sets ${found.path}, a permissions profile the start's flags do not pin, which can widen where the session writes: remove it from the project's ${CONFIG_FOLDER}/${CONFIG_FILE}, or open the session without open.restriction`;
}

/**
 * The project config files Codex CLI may load for a session started in a folder: `.codex/config.toml` in the folder
 * and each folder above it. Codex stops at the project's root (its `.git` by default) and loads them only for a
 * trusted project; teamrig reads up to the drive's root and trusted or not, so a marker or a trust it misreads never
 * lets one through. The person's own `config.toml` in Codex's folder (`CODEX_HOME`, else `~/.codex`) is left out:
 * it is theirs, not the workspace's.
 */
export function projectLoosening(env: HostDeps['env'], platform: HostDeps['platform']): ProjectLoosening {
  const path = platform === 'win32' ? win32 : posix;
  const codexHome = codexHomeOf(env, platform);
  const same = (one: string, two: string): boolean => (platform === 'win32' ? one.toLowerCase() === two.toLowerCase() : one === two);
  return {
    files: (project, userHome) => {
      const own = path.resolve(codexHome(userHome), CONFIG_FILE);
      const files: string[] = [];
      for (let folder = path.resolve(project); ; folder = path.dirname(folder)) {
        const file = path.join(folder, CONFIG_FOLDER, CONFIG_FILE);
        if (!same(file, own)) files.push(file);
        if (path.dirname(folder) === folder) return files;
      }
    },
    problem: projectConfigProblem,
  };
}
