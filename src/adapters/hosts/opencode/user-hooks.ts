import { posix, win32 } from 'node:path';
import {
  type ConfigLinesAnswer,
  type HostConfigLines,
  type HostDeps,
  type HostPaths,
  type HostUserHooks,
  type JsonRecord,
  type UserHooksAnswer,
} from '../../../plugin-api/index.ts';
import { writtenLoadStamp } from './load-stamp.ts';
import { bridgePluginFile, mergePluginList, PLUGIN_DIR } from './plugin-writer.ts';
import { buildRouting, type Routing } from './routing.ts';

/**
 * teamrig's OpenCode plugin, written beside the person's own plugins.
 *
 * OpenCode loads a plugin from a directory under its config folder's `plugins/`, not from a hooks file. The writer
 * therefore keeps the plugin folder teamrig owns (`plugins/teamrig/`), adds one entry for it to `opencode.json`, and
 * leaves every other plugin folder and every other config setting as it was. The bridge file is a shim; the setup's
 * node path and teamrig's plugin root are written into it, so the plugin never starts OpenCode's own runtime by
 * mistake.
 */
export function opencodeUserHooks(deps: HostDeps, paths: HostPaths): HostUserHooks {
  const path = deps.platform === 'win32' ? win32 : posix;
  /** The installed teamrig plugin's root, and the node path, both written by `setup` before the files are planned. */
  let root: string | undefined;
  let node: string | undefined;
  /** The commands the shipped hooks file gives each moment, read from `source` in `merge`. */
  let routing: Routing | undefined;
  /** The home folder the core last asked the files of, so a file's own folder is known when its text is planned. */
  let home: string | undefined;

  const pluginFolder = (userHome: string): string => path.join(paths.home(userHome), 'plugins', PLUGIN_DIR);
  const pluginFile = (userHome: string): string => path.join(pluginFolder(userHome), 'index.ts');
  const stampFile = (userHome: string): string => path.join(pluginFolder(userHome), 'load-stamp.json');

  const plugin: HostConfigLines = {
    file: (userHome) => {
      home = userHome;
      return pluginFile(userHome);
    },
    setting: "teamrig's OpenCode bridge plugin",
    merge: (current): ConfigLinesAnswer => {
      if (root === undefined || node === undefined || home === undefined || routing === undefined) {
        return { ok: false, problem: 'teamrig setup did not say where its plugin is, which node runs it, or how it routes the hooks' };
      }
      return bridgePluginFile(current, { node, root, dir: pluginFolder(home), routing });
    },
  };

  const stamp: HostConfigLines = {
    file: (userHome) => {
      home = userHome;
      return stampFile(userHome);
    },
    setting: "teamrig's OpenCode load stamp",
    merge: (current): ConfigLinesAnswer => {
      if (node === undefined) {
        return { ok: false, problem: 'teamrig setup did not say which node runs it' };
      }
      const written = writtenLoadStamp(current, node, new Date().toISOString());
      return written.ok ? { ok: true, text: written.text } : { ok: false, problem: written.problem };
    },
  };

  return {
    host: 'opencode',
    file: (userHome) => paths.userSettings(userHome),
    merge: (current: JsonRecord, source: unknown, pluginRoot: string, _launcher, launchNode): UserHooksAnswer => {
      if (launchNode === undefined || launchNode.trim() === '') {
        return { ok: false, problem: 'teamrig setup did not say which node runs it; nothing written' };
      }
      const built = buildRouting(source, pluginRoot);
      if (built === undefined) {
        return { ok: false, problem: 'teamrig\'s hooks file holds no command the OpenCode bridge can route; nothing written' };
      }
      root = pluginRoot;
      node = launchNode;
      routing = built;
      try {
        const merged = mergePluginList(current);
        return { ok: true, value: { file: merged.file, counts: { inserted: merged.inserted, unchanged: merged.unchanged, changed: 0, removed: 0 }, skipped: [] } };
      } catch (error) {
        return { ok: false, problem: error instanceof Error ? error.message : 'the OpenCode config could not be read' };
      }
    },
    afterWrite: [
      "restart OpenCode to load teamrig's plugin, or run `opencode reload` in a terminal to reload the running server's configuration; a session already open is not guarded until it restarts",
    ],
    configLines: [plugin, stamp],
  };
}
