import type { ChannelAnswer, HostPlugin, InstallReach, JsonRecord, MarketplaceAutoUpdate, MarketplaceRef, MarketplaceSource, PluginInstall } from '../../../plugin-api/index.ts';

/**
 * Claude Code's plugin store: `installed_plugins.json` (version 2) and `known_marketplaces.json` in its `plugins`
 * folder, the cache at `<config>/plugins/cache/<marketplace>/<plugin>/<version>` its installs run from, and
 * `claude plugin` for an update. The plugin's mod (`hooks/register.ts`) imports this file inside Claude Code, which
 * runs it without Node, so it imports nothing at run time: the plugin api's own guards bring Node modules with them.
 */

const LIST_FILE = 'installed_plugins.json';
const MARKETPLACES_FILE = 'known_marketplaces.json';
/** The variable Claude Code expands to a plugin's install folder in that plugin's hook commands. */
const ROOT_VARIABLE = '${CLAUDE_PLUGIN_ROOT}';

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOptionalText(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string';
}

function parsed(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return undefined;
  }
}

/** `user` serves every project; `project` and `local` the one at `projectPath`; any other scope none teamrig knows. */
function reachOf(scope: string, projectPath: string | undefined): InstallReach {
  if (scope === 'user') {
    return { kind: 'every project' };
  }
  const forAProject = scope === 'project' || scope === 'local';
  return forAProject && projectPath !== undefined ? { kind: 'project', path: projectPath } : { kind: 'unknown' };
}

function installOf(key: string, entry: unknown): PluginInstall | undefined {
  if (!isFields(entry)) {
    return undefined;
  }
  const { scope, installPath, version, gitCommitSha, projectPath } = entry;
  if (typeof scope !== 'string' || typeof installPath !== 'string') {
    return undefined;
  }
  if (!isOptionalText(version) || !isOptionalText(gitCommitSha) || !isOptionalText(projectPath)) {
    return undefined;
  }
  const at = key.lastIndexOf('@');
  const plugin = at < 0 ? key : key.slice(0, at);
  const marketplace = at < 0 ? '' : key.slice(at + 1);
  return { key, plugin, marketplace, reach: reachOf(scope, projectPath), installPath, version: version ?? '', revision: gitCommitSha ?? '' };
}

/** Each install under its `<plugin>@<marketplace>` key; undefined when any part is of another shape. */
function installs(listText: string): readonly PluginInstall[] | undefined {
  const file = parsed(listText);
  const plugins = isFields(file) ? file['plugins'] : undefined;
  if (!isFields(plugins)) {
    return undefined;
  }
  const listed: PluginInstall[] = [];
  for (const [key, entries] of Object.entries(plugins)) {
    if (!Array.isArray(entries)) {
      return undefined;
    }
    for (const entry of entries) {
      const install = installOf(key, entry);
      if (install === undefined) {
        return undefined;
      }
      listed.push(install);
    }
  }
  return listed;
}

/** A `directory` source is read in place; `github`, `git` and `url` ones are cloned to `installLocation`. */
function marketplaceSource(marketplacesText: string, name: string): MarketplaceSource | undefined {
  const known = parsed(marketplacesText);
  const entry = isFields(known) ? known[name] : undefined;
  if (!isFields(entry)) {
    return undefined;
  }
  const { source, installLocation } = entry;
  if (isFields(source) && source['source'] === 'directory') {
    const path = source['path'];
    return typeof path === 'string' && path !== '' ? { kind: 'directory', path } : undefined;
  }
  return typeof installLocation === 'string' && installLocation !== '' ? { kind: 'clone', installLocation } : undefined;
}

function partsOf(path: string): string[] {
  const parts = path.split(/[\\/]/);
  while (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

/**
 * Read from the plugin's own root, so the folder follows the configuration folder this Claude Code really uses
 * (`CLAUDE_CONFIG_DIR` too) with no environment read. A plugin run with `--plugin-dir` or from a marketplace that is a
 * local folder has none.
 */
function pluginsFolderOf(pluginRoot: string): string | undefined {
  const parts = partsOf(pluginRoot);
  const count = parts.length;
  if (count < 6 || parts[count - 5] !== 'plugins' || parts[count - 4] !== 'cache') {
    return undefined;
  }
  return parts.slice(0, count - 4).join('/');
}

/** Claude Code adds this folder to its Bash tool's PATH while the plugin is enabled. */
function isCacheBin(folder: string): boolean {
  const parts = partsOf(folder);
  return parts.at(-1) === 'bin' && pluginsFolderOf(parts.slice(0, -1).join('/')) !== undefined;
}

/** The marketplace first, so Claude Code sees the newest version, then the plugin: the way `/plugin` lands it. */
function updateSteps(plugin: string, marketplace: string): readonly (readonly string[])[] {
  return [
    ['plugin', 'marketplace', 'update', marketplace],
    ['plugin', 'update', `${plugin}@${marketplace}`],
  ];
}

/**
 * The marketplace added from its GitHub repository, or its clone updated when Claude Code already lists one, then the
 * plugin installed at Claude Code's default user scope, which serves every project: the way `/plugin` lands a first
 * install. An install reads the clone as it is, so a plugin its catalog gained since is not found without the update
 * (probed 12-24). A marketplace in a local folder is read in place and needs neither.
 */
function installSteps(marketplacesText: string, plugin: string, marketplace: string, repository: string): readonly (readonly string[])[] {
  const install = ['plugin', 'install', `${plugin}@${marketplace}`];
  const source = marketplaceSource(marketplacesText, marketplace);
  if (source === undefined) {
    return [['plugin', 'marketplace', 'add', repository], install];
  }
  return source.kind === 'clone' ? [['plugin', 'marketplace', 'update', marketplace], install] : [install];
}

/** The plugin uninstalled from Claude Code's default user scope, the one `installSteps` installs it at. */
function uninstallSteps(plugin: string, marketplace: string): readonly (readonly string[])[] {
  return [['plugin', 'uninstall', `${plugin}@${marketplace}`]];
}

/** A cloned marketplace's `source` record: `github` names its `repo`, `git` its `url`; others are not a git clone. */
interface CloneSource {
  readonly fields: Fields;
  /** What `claude plugin marketplace add` takes for it, before any `#<ref>`. */
  readonly argument: string;
  readonly ref: string | undefined;
}

function cloneSourceOf(source: unknown): CloneSource | undefined {
  if (!isFields(source)) {
    return undefined;
  }
  const kind = source['source'];
  const argument = kind === 'github' ? source['repo'] : kind === 'git' ? source['url'] : undefined;
  const ref = source['ref'];
  if (typeof argument !== 'string' || argument === '' || !isOptionalText(ref)) {
    return undefined;
  }
  return { fields: source, argument, ref: ref === '' ? undefined : ref };
}

/** The marketplace list's whole entry for `name`; undefined when it is not listed or of another shape. */
function knownEntryOf(marketplacesText: string, name: string): Fields | undefined {
  const known = parsed(marketplacesText);
  const entry = isFields(known) ? known[name] : undefined;
  return isFields(entry) ? entry : undefined;
}

function knownCloneOf(marketplacesText: string, name: string): CloneSource | undefined {
  return cloneSourceOf(knownEntryOf(marketplacesText, name)?.['source']);
}

function marketplaceRef(marketplacesText: string, name: string): MarketplaceRef | undefined {
  const clone = knownCloneOf(marketplacesText, name);
  return clone === undefined ? undefined : { ref: clone.ref };
}

/** The source record following `ref`, every other field kept; no `ref` field for the default branch. */
function withRef(source: Fields, ref: string | undefined): Fields {
  const kept = Object.entries(source).filter(([key]) => key !== 'ref');
  return Object.fromEntries(ref === undefined ? kept : [...kept, ['ref', ref]]);
}

/**
 * The settings with `extraKnownMarketplaces.<marketplace>.source` following `ref`; undefined when they hold no such
 * entry or it already does. Claude Code refuses `marketplace add <repo>#<ref>` while that entry names the source
 * without the ref (probed 11-23 on 2.1.330), so the entry changes first.
 */
function settingsFollowing(settings: JsonRecord, marketplace: string, ref: string | undefined): JsonRecord | undefined {
  const extra = settings['extraKnownMarketplaces'];
  const entry = isFields(extra) ? extra[marketplace] : undefined;
  const source = isFields(entry) ? entry['source'] : undefined;
  if (!isFields(extra) || !isFields(entry) || !isFields(source)) {
    return undefined;
  }
  const current = source['ref'];
  if (current === ref || (ref === undefined && current === '')) {
    return undefined;
  }
  return { ...settings, extraKnownMarketplaces: { ...extra, [marketplace]: { ...entry, source: withRef(source, ref) } } };
}

/** The marketplace added again at `ref`, so its clone checks the ref out, then the plugin reinstalled from it. */
function channelPlan(settings: JsonRecord, marketplacesText: string, plugin: string, marketplace: string, ref: string | undefined): ChannelAnswer {
  const clone = knownCloneOf(marketplacesText, marketplace);
  if (clone === undefined) {
    return { ok: false, problem: `the marketplace ${marketplace} is not a git clone Claude Code knows of, so it follows no branch` };
  }
  const moves = clone.ref !== ref;
  const steps = moves
    ? [
        ['plugin', 'marketplace', 'add', ref === undefined ? clone.argument : `${clone.argument}#${ref}`],
        ['plugin', 'update', `${plugin}@${marketplace}`],
      ]
    : [];
  return { ok: true, value: { settings: settingsFollowing(settings, marketplace, ref), before: clone.ref, after: ref, steps } };
}

/** A clone URL of a repository on github.com itself, over https or ssh; its `owner/name` is the first group. */
const GITHUB_CLONE_URL = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/iu;

/** Whether a marketplace's `source` record is `repository` on GitHub, by its name or its clone URL, at any ref. */
function isRepository(source: unknown, repository: string): boolean {
  const clone = cloneSourceOf(source);
  const named = clone?.fields['source'] === 'git' ? GITHUB_CLONE_URL.exec(clone.argument)?.[1] : clone?.argument;
  return named?.toLowerCase() === repository.toLowerCase();
}

function marketplaceFrom(marketplacesText: string, repositories: readonly string[]): string | undefined {
  const known = parsed(marketplacesText);
  const names = isFields(known) ? Object.keys(known) : [];
  for (const repository of repositories) {
    const name = names.find((each) => isRepository(knownEntryOf(marketplacesText, each)?.['source'], repository));
    if (name !== undefined) {
      return name;
    }
  }
  return undefined;
}

/**
 * Claude Code updates a marketplace's plugins as it starts when `autoUpdate` says so on the settings'
 * `extraKnownMarketplaces` entry, then on the marketplace list's entry (where `/plugin` writes a person's toggle), and
 * leaves a marketplace that is not Anthropic's own off by default. No command sets it, and Claude Code rewrites its
 * list, so teamrig's default goes into the settings, whose entry needs the marketplace's `source`. A source the settings
 * name themselves is held to `repository` as the list's is.
 */
function autoUpdatePlan(settings: JsonRecord, marketplacesText: string, marketplace: string, repository: string): MarketplaceAutoUpdate | undefined {
  const known = knownEntryOf(marketplacesText, marketplace);
  const { extraKnownMarketplaces: extra = {} } = settings;
  const { [marketplace]: entry = {} } = isFields(extra) ? extra : {};
  if (known === undefined || !isFields(extra) || !isFields(entry)) {
    return undefined;
  }
  const { autoUpdate: chosen = known['autoUpdate'], source = known['source'] } = entry;
  if (chosen !== undefined) {
    return typeof chosen === 'boolean' ? { kind: 'chosen', on: chosen } : undefined;
  }
  if (!isRepository(known['source'], repository) || !isRepository(source, repository)) {
    return { kind: 'other source' };
  }
  const next = { ...entry, source, autoUpdate: true };
  return { kind: 'write', settings: { ...settings, extraKnownMarketplaces: { ...extra, [marketplace]: next } } };
}

export const hostPlugin: HostPlugin = {
  listFile: LIST_FILE,
  marketplacesFile: MARKETPLACES_FILE,
  rootVariable: ROOT_VARIABLE,
  installs,
  marketplaceSource,
  pluginsFolderOf,
  isCacheBin,
  updateSteps,
  installSteps,
  uninstallSteps,
  marketplaceFrom,
  marketplaceRef,
  channelPlan,
  autoUpdatePlan,
};
