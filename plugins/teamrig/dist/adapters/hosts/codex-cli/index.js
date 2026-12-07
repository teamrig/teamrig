import { defineHost, unsupported } from "../../../plugin-api/index.js";
import { declaration } from "./declaration.js";
import { hookBridge } from "./hook-bridge.js";
import { hostModels } from "./models.js";
import { sessionLauncher } from "./session-launcher.js";
import { hostSteps } from "./steps.js";
import { codexSecretFiles } from "./secret-files.js";
import { toolCallShape } from "./tool-call.js";
import { transcriptReader } from "./transcript.js";
import { codexTranscriptFiles } from "./transcript-files.js";
import { usageMeter } from "./usage.js";
import { codexPermissions } from "./permissions.js";
import { codexPluginSkills } from "./plugin-skills.js";
import { codexUserHooks } from "./user-hooks.js";
/** The one reason every port gives until it is built in this folder. */
const NOT_BUILT = unsupported('not built for Codex CLI yet');
/**
 * The Codex CLI adapter. Its hook input and replies, its tools by kind, its rollout reader and the rollout files it finds by thread, its usage meter, its secret files, its sessions' identity and process, its models and the steps its person types are wired, so the guards
 * read a Codex session's calls and the secret guard keeps Codex's login and history from every session; teamrig's
 * hooks are merged into the person's own hooks file, and each other port turns from unsupported to built here as it is wired and
 * proved on a real Codex. The manifest claims no feature until a live run proves it.
 */
export default defineHost({
    declaration,
    create: (deps) => {
        const toolCall = toolCallShape(deps.platform);
        return {
            hooks: hookBridge(toolCall),
            toolCall,
            transcripts: transcriptReader,
            transcriptFiles: codexTranscriptFiles(deps.env, deps.platform),
            usage: usageMeter,
            statusLine: NOT_BUILT,
            paths: NOT_BUILT,
            secrets: { secretFiles: () => codexSecretFiles(deps.env, deps.platform) },
            permissions: codexPermissions(deps.env, deps.platform),
            plugin: NOT_BUILT,
            launcher: sessionLauncher(deps.env, deps.platform),
            models: hostModels,
            steps: hostSteps,
            userHooks: codexUserHooks(deps.env, deps.platform),
            pluginSkills: codexPluginSkills(deps.env, deps.platform),
            moveFiles: NOT_BUILT,
        };
    },
});
