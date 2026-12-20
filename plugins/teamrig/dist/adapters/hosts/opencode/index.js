import { defineHost, unsupported } from "../../../plugin-api/index.js";
import { declaration } from "./declaration.js";
import { hookBridge } from "./hook-bridge.js";
import { hostPaths } from "./paths.js";
import { opencodePermissions } from "./permissions.js";
import { toolCallShape } from "./tool-call.js";
import { opencodeUserHooks } from "./user-hooks.js";
/**
 * The OpenCode host adapter: its hook input and replies, its tool-call shapes, its folders, and the setup writer that
 * puts the generated bridge plugin beside the person's own plugins. Every other port answers `unsupported` until its
 * slice lands, so the manifest never claims what no port holds.
 */
export default defineHost({
    declaration,
    create: (deps) => {
        const toolCall = toolCallShape(deps.platform);
        const paths = hostPaths(deps.env, deps.platform);
        return {
            hooks: hookBridge(toolCall),
            toolCall,
            transcripts: unsupported('OpenCode transcripts port is not built yet'),
            transcriptFiles: unsupported('OpenCode transcript files port is not built yet'),
            usage: unsupported('OpenCode usage port is not built yet'),
            statusLine: unsupported('OpenCode status line port is not built yet'),
            paths,
            // OpenCode names no file of its own as a secret home; the guards read the core's list.
            secrets: { secretFiles: () => [] },
            permissions: opencodePermissions(deps, paths),
            plugin: unsupported('OpenCode plugin store port is not built yet'),
            launcher: unsupported('OpenCode session launcher port is not built yet'),
            models: unsupported('OpenCode models port is not built yet'),
            steps: unsupported('OpenCode steps port is not built yet'),
            userHooks: opencodeUserHooks(deps, paths),
            pluginSkills: unsupported('OpenCode plugin skills port is not built yet'),
            moveFiles: unsupported('OpenCode move files port is not built yet'),
        };
    },
});
