import { posix, win32 } from 'node:path';
import {} from "../../../plugin-api/index.js";
import { writtenLoadStamp } from "./load-stamp.js";
import { bridgePluginFile, mergePluginList, PLUGIN_DIR } from "./plugin-writer.js";
import { buildRouting } from "./routing.js";
/**
 * teamrig's OpenCode plugin, written beside the person's own plugins.
 *
 * OpenCode loads a plugin from a directory under its config folder's `plugins/`, not from a hooks file. The writer
 * therefore keeps the plugin folder teamrig owns (`plugins/teamrig/`), adds one entry for it to `opencode.json`, and
 * leaves every other plugin folder and every other config setting as it was. The bridge file is a shim; the setup's
 * node path and teamrig's plugin root are written into it, so the plugin never starts OpenCode's own runtime by
 * mistake.
 */
export function opencodeUserHooks(deps, paths) {
    const path = deps.platform === 'win32' ? win32 : posix;
    /** The installed teamrig plugin's root, and the node path, both written by `setup` before the files are planned. */
    let root;
    let node;
    /** The commands the shipped hooks file gives each moment, read from `source` in `merge`. */
    let routing;
    /** The home folder the core last asked the files of, so a file's own folder is known when its text is planned. */
    let home;
    const pluginFolder = (userHome) => path.join(paths.home(userHome), 'plugins', PLUGIN_DIR);
    const pluginFile = (userHome) => path.join(pluginFolder(userHome), 'index.ts');
    const stampFile = (userHome) => path.join(pluginFolder(userHome), 'load-stamp.json');
    const plugin = {
        file: (userHome) => {
            home = userHome;
            return pluginFile(userHome);
        },
        setting: "teamrig's OpenCode bridge plugin",
        merge: (current) => {
            if (root === undefined || node === undefined || home === undefined || routing === undefined) {
                return { ok: false, problem: 'teamrig setup did not say where its plugin is, which node runs it, or how it routes the hooks' };
            }
            return bridgePluginFile(current, { node, root, dir: pluginFolder(home), routing });
        },
    };
    const stamp = {
        file: (userHome) => {
            home = userHome;
            return stampFile(userHome);
        },
        setting: "teamrig's OpenCode load stamp",
        merge: (current) => {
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
        merge: (current, source, pluginRoot, _launcher, launchNode) => {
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
            }
            catch (error) {
                return { ok: false, problem: error instanceof Error ? error.message : 'the OpenCode config could not be read' };
            }
        },
        afterWrite: [
            "restart OpenCode, or run /reload-plugins in it, to load teamrig's plugin; a session already open is not guarded until it restarts",
        ],
        configLines: [plugin, stamp],
    };
}
