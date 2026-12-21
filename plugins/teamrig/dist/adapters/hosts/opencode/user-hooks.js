import { posix, win32 } from 'node:path';
import {} from "../../../plugin-api/index.js";
import { writtenLoadStamp } from "./load-stamp.js";
import { CODE_MODE_DENY_NOTICE } from "./permissions.js";
import { bridgePluginFile, mergePluginList, PLUGIN_DIR } from "./plugin-writer.js";
import { buildRouting } from "./routing.js";
export function opencodeUserHooks(deps, paths) {
    const path = deps.platform === 'win32' ? win32 : posix;
    /** The plan `merge` builds; the config-line writers refuse to run without it or before their own `file`. */
    let plan;
    /** The home folder the core last asked the config lines of, so a generated file's folder is known. */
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
            if (plan === undefined || home === undefined) {
                return { ok: false, problem: 'teamrig setup did not say where its plugin is, which node runs it, or how it routes the hooks' };
            }
            return bridgePluginFile(current, { node: plan.node, root: plan.root, dir: pluginFolder(home), routing: plan.routing });
        },
    };
    const stamp = {
        file: (userHome) => {
            home = userHome;
            return stampFile(userHome);
        },
        setting: "teamrig's OpenCode load stamp",
        merge: (current) => {
            if (plan === undefined) {
                return { ok: false, problem: 'teamrig setup did not say which node runs it' };
            }
            const written = writtenLoadStamp(current, plan.node, new Date().toISOString());
            return written.ok ? { ok: true, text: written.text } : { ok: false, problem: written.problem };
        },
    };
    return {
        host: 'opencode',
        file: (userHome) => paths.userSettings(userHome),
        merge: (current, source, pluginRoot, _launcher, launchNode) => {
            // A failed or new setup never leaves an earlier plan for the config-line writers to use.
            plan = undefined;
            home = undefined;
            if (launchNode === undefined || launchNode.trim() === '') {
                return { ok: false, problem: 'teamrig setup did not say which node runs it; nothing written' };
            }
            const built = buildRouting(source, pluginRoot);
            if (built === undefined) {
                return { ok: false, problem: 'teamrig\'s hooks file holds no command the OpenCode bridge can route; nothing written' };
            }
            try {
                const merged = mergePluginList(current);
                plan = { node: launchNode, root: pluginRoot, routing: built };
                return { ok: true, value: { file: merged.file, counts: { inserted: merged.inserted, unchanged: merged.unchanged, changed: 0, removed: 0 }, skipped: [] } };
            }
            catch (error) {
                return { ok: false, problem: error instanceof Error ? error.message : 'the OpenCode config could not be read' };
            }
        },
        afterWrite: [
            "restart OpenCode to load teamrig's plugin, or run `opencode reload` in a terminal to reload the running server's configuration; a session already open is not guarded until it restarts",
            `teamrig's guards need OpenCode's Code Mode \`execute\` tool denied in your opencode.json's permission object (\`"execute": "deny"\`), which teamrig never writes for you. ${CODE_MODE_DENY_NOTICE}`,
        ],
        configLines: [plugin, stamp],
    };
}
