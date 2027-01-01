import { defineHost, unsupported } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';
import { hookBridge } from './hook-bridge.ts';
import { hostModels } from './models.ts';
import { hostMoveFiles } from './move-files.ts';
import { hostPaths } from './paths.ts';
import { antigravityPermissions } from './permissions.ts';
import { antigravityPluginSkills } from './plugin-skills.ts';
import { antigravitySessionLauncher } from './session-launcher.ts';
import { statusLine } from './status-line.ts';
import { hostSteps } from './steps.ts';
import { toolCallShape } from './tool-call.ts';
import { antigravityTranscriptFiles } from './transcript-files.ts';
import { antigravityTranscriptReader } from './transcript.ts';
import { antigravityUsageMeter } from './usage.ts';
import { antigravityUserHooks } from './user-hooks.ts';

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
      account: unsupported('agy has no command that reports its sign-in; it asks at its first start'),
    };
  },
});
