import { basename, dirname, join, posix, win32 } from 'node:path';
import type { HostDeps, HostPaths } from '../../../plugin-api/index.ts';
import { claudeProjectSlug } from './transcript-layout.ts';

/** Moves Claude Code's own folder (settings, plugins, transcripts) away from `~/.claude`. */
export const CONFIG_DIR = 'CLAUDE_CONFIG_DIR';
/** Moves Claude Code's temporary files, session scratchpads among them, away from the system's temporary folder. */
export const TEMP_DIR = 'CLAUDE_CODE_TMPDIR';

/** The folder Claude Code keeps a project's own files in, under the project folder or one of its worktrees. */
const PROJECT_DIR = '.claude';
/** The settings files in that folder, in the order Claude Code reads them, with whose each one is. */
const FOLDER_SETTINGS = [
  ['settings.json', 'shared'],
  ['settings.local.json', 'local'],
] as const;
/** The instruction files Claude Code reads in a folder, as path parts below it, in the order it reads them. */
const FOLDER_INSTRUCTIONS: readonly (readonly string[])[] = [['CLAUDE.md'], ['CLAUDE.local.md'], [PROJECT_DIR, 'CLAUDE.md']];
/** The index of a project's memory, the one memory file Claude Code loads at a session's start. */
const MEMORY_INDEX = 'MEMORY.md';

/**
 * A file in a project's skill folder or the default own one, `.claude/skills/<name>/<file>`, with forward slashes;
 * the any-case form is for platforms whose filesystems ignore case.
 */
const SKILL_FILE = /(?:^|\/)\.claude\/skills\/([^/]+)\/[^/]/;
const SKILL_FILE_ANY_CASE = new RegExp(SKILL_FILE.source, 'i');

/**
 * The skill a file is in: below `.claude/skills/<name>/`, or below `<CLAUDE_CONFIG_DIR>/skills/<name>/` when that
 * variable moves the person's own folder. Slashes may be either way; case counts only where the platform's does.
 */
function skillOfFile(path: string, env: HostDeps['env'], platform: HostDeps['platform']): string | undefined {
  const slashed = path.replaceAll('\\', '/');
  const inProject = (CASE_BLIND.has(platform) ? SKILL_FILE_ANY_CASE : SKILL_FILE).exec(slashed)?.[1];
  const configDir = setIn(env, CONFIG_DIR);
  if (inProject !== undefined || configDir === undefined) {
    return inProject;
  }
  const fold = (text: string): string => (CASE_BLIND.has(platform) ? text.toLowerCase() : text);
  const own = `${configDir.replaceAll('\\', '/').replace(/\/+$/, '')}/skills/`;
  if (!fold(slashed).startsWith(fold(own))) {
    return undefined;
  }
  const [name, ...rest] = slashed.slice(own.length).split('/');
  return name !== undefined && name !== '' && rest.some((part) => part !== '') ? name : undefined;
}

/** The variable's value, or undefined when it is unset or blank: a blank one moves nothing. */
function setIn(env: HostDeps['env'], name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

/** Platforms whose default filesystems (NTFS, APFS) ignore case, so a folder's name matches there in any case. */
const CASE_BLIND: ReadonlySet<HostDeps['platform']> = new Set(['win32', 'darwin']);
/** One of Claude Code's worktrees in a path, `<project>/.claude/worktrees/<name>`, with either separator. */
const WORKTREE = /[\\/]\.claude[\\/]worktrees[\\/][^\\/]+/;
const WORKTREE_ANY_CASE = new RegExp(WORKTREE.source, 'i');

/**
 * For a path at or below a worktree Claude Code made (`<project>/.claude/worktrees/<name>[/<rest>]`, by EnterWorktree
 * or `claude --worktree`), the same place in the project's folder (`<project>[/<rest>]`); undefined for any other
 * path. A project at a root stays a root: the root keeps its separator.
 */
function worktreeRepoOf(path: string, platform: HostDeps['platform']): string | undefined {
  const match = (CASE_BLIND.has(platform) ? WORKTREE_ANY_CASE : WORKTREE).exec(path);
  if (match === null) {
    return undefined;
  }
  const head = path.slice(0, match.index);
  const tail = path.slice(match.index + match[0].length);
  const atRoot = tail === '' && (head === '' || head.endsWith(':'));
  return atRoot ? `${head}${(platform === 'win32' ? win32 : posix).sep}` : `${head}${tail}`;
}

/** Where Claude Code keeps its files, in the environment of one run on `platform`. */
export function hostPaths(env: HostDeps['env'], platform: HostDeps['platform']): HostPaths {
  const home = (userHome: string): string => setIn(env, CONFIG_DIR) ?? join(userHome, '.claude');
  /** Its temporary files: a session's scratchpad is `<it>/<project folder>/<session>/scratchpad`. */
  const temp = (systemTemp: string): string => join(setIn(env, TEMP_DIR) ?? systemTemp, 'claude');
  /** A project's memory: `<its folder>/projects/<the project's folder name>/memory`. */
  const memoryFolder = (userHome: string, project: string): string => join(home(userHome), 'projects', claudeProjectSlug(project), 'memory');
  return {
    home,
    userSettings: (userHome) => join(home(userHome), 'settings.json'),
    folderSettings: (folder) => FOLDER_SETTINGS.map(([name, kind]) => ({ path: join(folder, PROJECT_DIR, name), kind })),
    worktrees: (project) => join(project, PROJECT_DIR, 'worktrees'),
    worktreeRepo: (path) => worktreeRepoOf(path, platform),
    userInstructions: (userHome) => join(home(userHome), 'CLAUDE.md'),
    folderInstructions: (folder) => FOLDER_INSTRUCTIONS.map((parts) => join(folder, ...parts)),
    userRules: (userHome) => join(home(userHome), 'rules'),
    projectRules: (project) => join(project, PROJECT_DIR, 'rules'),
    skills: (userHome) => join(home(userHome), 'skills'),
    projectSkills: (project) => join(project, PROJECT_DIR, 'skills'),
    skillOf: (path) => skillOfFile(path, env, platform),
    userAgents: (userHome) => join(home(userHome), 'agents'),
    projectAgents: (project) => join(project, PROJECT_DIR, 'agents'),
    // A person's own local settings beside the shared ones, their slash commands and output styles.
    userSetupExtras: (userHome) => ['settings.local.json', 'commands', 'output-styles'].map((name) => join(home(userHome), name)),
    projectSetupExtras: (project) => [join(project, PROJECT_DIR, 'commands')],
    memoryFolder,
    memoryIndex: (userHome, project) => join(memoryFolder(userHome, project), MEMORY_INDEX),
    memoryFolders: (userHome) => join(home(userHome), 'projects', '*', 'memory'),
    scratchpads: (systemTemp) => join(temp(systemTemp), '*', '*', 'scratchpad'),
    // A transcript is `<project folder>/<session>.jsonl`, and the scratchpad keeps both names.
    scratchpadOf: (transcript, systemTemp) => join(temp(systemTemp), basename(dirname(transcript)), basename(transcript, '.jsonl'), 'scratchpad'),
    planFile: (userHome, slug) => join(home(userHome), 'plans', `${slug}.md`),
    shellSnapshots: (userHome) => join(home(userHome), 'shell-snapshots'),
    transcriptsFolder: (userHome) => join(home(userHome), 'projects'),
    pluginsFolder: (userHome) => join(home(userHome), 'plugins'),
    // Where the login is in the system's keychain (macOS) the file is absent, which a stat reads as no new login.
    loginFile: (userHome) => join(home(userHome), '.credentials.json'),
  };
}
