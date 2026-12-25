import { defineHost, unsupported } from "../../../plugin-api/index.js";
import { declaration } from "./declaration.js";
import { hookBridge } from "./hook-bridge.js";
import { hostModels } from "./models.js";
import { hostMoveFiles } from "./move-files.js";
import { hostPaths } from "./paths.js";
import { antigravityPermissions } from "./permissions.js";
import { antigravityPluginSkills } from "./plugin-skills.js";
import { antigravitySessionLauncher } from "./session-launcher.js";
import { statusLine } from "./status-line.js";
import { hostSteps } from "./steps.js";
import { toolCallShape } from "./tool-call.js";
import { antigravityTranscriptFiles } from "./transcript-files.js";
import { antigravityTranscriptReader } from "./transcript.js";
import { antigravityUsageMeter } from "./usage.js";
import { antigravityUserHooks } from "./user-hooks.js";
/**
 * The Antigravity host adapter: translates Antigravity's `hooks.json` lifecycle events, tool call shapes, and
 * workspace/config paths for teamrig; its models and the steps its person types are wired too. Ports not yet wired for
 * Antigravity return `unsupported(...)`.
 */
export default defineHost({
    declaration,
    create: (deps) => {
        const toolCall = toolCallShape(deps.platform);
        const paths = hostPaths(deps.platform);
        return {
            hooks: hookBridge(toolCall),
            toolCall,
            transcripts: antigravityTranscriptReader,
            transcriptFiles: antigravityTranscriptFiles(paths, deps.platform),
            usage: antigravityUsageMeter,
            statusLine,
            paths,
            secrets: { secretFiles: () => [] },
            permissions: antigravityPermissions(paths, deps.platform),
            plugin: unsupported('Antigravity CLI plugin store port is not built yet'),
            launcher: antigravitySessionLauncher(deps.env),
            models: hostModels,
            steps: hostSteps,
            userHooks: antigravityUserHooks(deps.platform),
            pluginSkills: antigravityPluginSkills(deps.platform),
            moveFiles: hostMoveFiles(paths),
        };
    },
});
