import { defineHost, unsupported } from "../../../plugin-api/index.js";
import { declaration } from "./declaration.js";
import { hookBridge } from "./hook-bridge.js";
import { hostModels } from "./models.js";
import { hostPaths } from "./paths.js";
import { opencodePermissions } from "./permissions.js";
import { sessionLauncher } from "./session-launcher.js";
import { hostSteps } from "./steps.js";
import { toolCallShape } from "./tool-call.js";
import { opencodeTranscriptReader } from "./transcript.js";
import { opencodeUserHooks } from "./user-hooks.js";
/**
 * The OpenCode host adapter: its hook input and replies, its tool-call shapes, its folders, the setup writer that
 * puts the generated bridge plugin beside the person's own plugins, its session launcher, steps, models and the
 * export reader. Ports of later slices answer `unsupported`, so the manifest never claims what no port holds.
 */
export default defineHost({
    declaration,
    create: (deps) => {
        const toolCall = toolCallShape(deps.platform);
        const paths = hostPaths(deps.env, deps.platform);
        return {
            hooks: hookBridge(toolCall),
            toolCall,
            transcripts: opencodeTranscriptReader,
            transcriptFiles: unsupported('OpenCode keeps sessions in one database; teamrig reads session export, not transcript files'),
            usage: unsupported('OpenCode usage port is not built yet'),
            statusLine: unsupported('OpenCode status line port is not built yet'),
            paths,
            // OpenCode names no file of its own as a secret home; the guards read the core's list.
            secrets: { secretFiles: () => [] },
            permissions: opencodePermissions(deps, paths),
            plugin: unsupported('OpenCode plugin store port is not built yet'),
            launcher: sessionLauncher(deps.env),
            models: hostModels,
            steps: hostSteps(deps.platform),
            userHooks: opencodeUserHooks(deps, paths),
            pluginSkills: unsupported('OpenCode plugin skills port is not built yet'),
            moveFiles: unsupported('OpenCode move files port is not built yet'),
        };
    },
});
