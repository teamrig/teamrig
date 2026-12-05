import { join, posix } from 'node:path';
import type { Files } from '../core/files.ts';
import { isRecord, isStringArray, type JsonRecord } from '../core/guards.ts';
import { KIT_NAME } from '../core/home.ts';
import { appliesTo } from '../plugin-store/installs.ts';
import { newestNear, storeTimesOf } from '../plugin-store/store.ts';
import type { PluginInstall } from '../ports/host/index.ts';
import { pathsIfKnown, pluginIfKept } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * How long the plugin store must stand still before the idle pass reopens a session (T1100): a tab that loads plugins
 * while an install is copied loads part of one and runs without teamrig's hooks (T561, T1002), and no one watches a
 * tab the pass reopened.
 */
export const REOPEN_SETTLE_MS = 30_000;

/** teamrig's hooks file, which names its mod modules and the scripts its hooks run, in its install folder. */
const KIT_HOOKS = 'hooks/hooks.json';

/** Whether a tab opened now loads whole plugins: settled, or why not. */
export type InstallState = { readonly kind: 'settled' } | { readonly kind: 'unsettled'; readonly why: string };

const SETTLED: InstallState = { kind: 'settled' };

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The files a hooks file needs, as paths in the install folder: the mod modules it names, then each script its hooks
 * run (named under the host's `rootVariable`), once each; undefined when it does not read as one.
 */
function neededOf(text: string, rootVariable: string): readonly string[] | undefined {
  const file = parsedJson(text);
  if (!isRecord(file)) {
    return undefined;
  }
  const modules = file['modules'] ?? [];
  const hooks = file['hooks'] ?? {};
  if (!isStringArray(modules) || !isRecord(hooks)) {
    return undefined;
  }
  return [...new Set([...modules.map((module) => posix.join('hooks', module)), ...scriptsOf(hooks, `${rootVariable}/`)])];
}

/**
 * The install-folder files the hook commands of a hooks file's `hooks` run, read from each command's words and args
 * (`node <root>dist/cli/guard-main.js`, `root` the host's word for the install folder and a slash). Read from the
 * file, never a fixed list, so an install that lacks a script a later version's hooks run is held too: a missing
 * script fails its hook open (T1854).
 */
function scriptsOf(hooks: JsonRecord, root: string): string[] {
  const groups = Object.values(hooks).flatMap((each) => (Array.isArray(each) ? each.filter(isRecord) : []));
  const commands = groups.flatMap((group) => {
    const each = group['hooks'];
    return Array.isArray(each) ? each.filter(isRecord) : [];
  });
  return commands.flatMap((hook) => {
    const { command, args } = hook;
    const words = [...(typeof command === 'string' ? command.split(/\s+/) : []), ...(isStringArray(args) ? args : [])];
    return words.filter((word) => word.startsWith(root)).map((word) => posix.normalize(word.slice(root.length)));
  });
}

/** What a teamrig install lacks of the files its hooks need, in the order a tab loads them; undefined when none. */
async function lackOf(files: Files, install: PluginInstall, rootVariable: string): Promise<string | undefined> {
  const hooks = await files.read(join(install.installPath, KIT_HOOKS));
  if (hooks === undefined) {
    return KIT_HOOKS;
  }
  const needed = neededOf(hooks, rootVariable);
  if (needed === undefined) {
    return `a ${KIT_HOOKS} that reads as a hooks file`;
  }
  for (const path of needed) {
    if ((await files.modifiedAt(join(install.installPath, path))) === undefined) {
      return path;
    }
  }
  return undefined;
}

/**
 * Whether a session reopened now for `project` would load whole plugins: each teamrig install that applies to it has
 * its hooks file, the mod modules that file names and the scripts its hooks run, and no part of the store an install
 * writes changed within REOPEN_SETTLE_MS (`storeTimesOf`: a copy names the new version before it ends). On a host that
 * keeps no plugin store or whose folders teamrig does not know, or with no plugin list, there is no store to wait for (a
 * plugin run from a folder); a list that does not read as the host's is a store mid-write.
 */
export async function installStateOf(runtime: Pick<CliRuntime, 'files' | 'pluginStore' | 'env' | 'userHome' | 'clock' | 'host' | 'platform'>, project: string): Promise<InstallState> {
  const plugin = pluginIfKept(runtime);
  const pluginsFolder = pathsIfKnown(runtime)?.pluginsFolder(runtime.userHome);
  if (plugin === undefined || pluginsFolder === undefined) {
    return SETTLED;
  }
  const text = await runtime.files.read(join(pluginsFolder, plugin.listFile));
  if (text === undefined) {
    return SETTLED;
  }
  const installs = plugin.installs(text)?.filter((install) => appliesTo(install, project));
  if (installs === undefined) {
    return { kind: 'unsettled', why: `${plugin.listFile} does not read as the host's plugin list` };
  }
  for (const install of installs) {
    if (install.plugin === KIT_NAME) {
      const lack = await lackOf(runtime.files, install, plugin.rootVariable);
      if (lack !== undefined) {
        return { kind: 'unsettled', why: `${KIT_NAME} ${install.version} lacks ${lack}` };
      }
    }
  }
  const now = runtime.clock.now();
  const changedAt = newestNear(await storeTimesOf(runtime.pluginStore, [join(pluginsFolder, plugin.listFile), join(pluginsFolder, plugin.marketplacesFile)], installs), now, REOPEN_SETTLE_MS);
  if (changedAt === undefined) {
    return SETTLED;
  }
  const seconds = Math.max(0, Math.floor((now - changedAt) / 1000));
  return { kind: 'unsettled', why: `the plugin store changed ${seconds} s ago, under ${REOPEN_SETTLE_MS / 1000} s: an install may still be copying` };
}

/** Why a reopen waits, as the pass and its act say it, for an install unsettled for `why`. */
export function settleWaitText(why: string): string {
  return `${why}, so the reopen waits for a settled install`;
}
