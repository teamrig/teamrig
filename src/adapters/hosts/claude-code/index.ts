import { defineHost, unsupported } from '../../../plugin-api/index.ts';
import { hostAccount } from './account.ts';
import { declaration } from './declaration.ts';
import { hookBridge } from './hook-bridge.ts';
import { hostModels } from './models.ts';
import { hostMoveFiles } from './move-files.ts';
import { hostPaths } from './paths.ts';
import { hostPermissions } from './permissions.ts';
import { hostPlugin } from './plugin.ts';
import { hostSecrets } from './secret-files.ts';
import { sessionLauncher } from './session-launcher.ts';
import { statusLine } from './status-line.ts';
import { hostSteps } from './steps.ts';
import { toolCallShape } from './tool-call.ts';
import { transcriptFiles } from './transcript-files.ts';
import { transcriptReader } from './transcript.ts';
import { usageMeter } from './usage.ts';

/**
 * The Claude Code adapter: its hook input and replies, its tools by kind, its transcripts, what its calls cost, its
 * status line, where it keeps its files, which of them are secrets, its permission rules, its plugin store, who it
 * says a run is, its models, the steps its person types and the files a team's move carries. Each further port moves here from the core as the port
 * split names it.
 */

/** Claude Code runs teamrig's hooks from the installed plugin itself, so no hooks file of the person's needs them. */
const PLUGIN_HOOKS = unsupported("Claude Code runs teamrig's hooks from its plugin");
const PLUGIN_SKILLS = unsupported("Claude Code loads teamrig's skills from its plugin");
export default defineHost({
  declaration,
  create: (deps) => {
    const toolCall = toolCallShape(deps.platform);
    const paths = hostPaths(deps.env, deps.platform);
    return {
      hooks: hookBridge(toolCall),
      toolCall,
      transcripts: transcriptReader,
      transcriptFiles: transcriptFiles(paths, deps.platform),
      usage: usageMeter,
      statusLine,
      paths,
      secrets: hostSecrets(deps.env, deps.platform),
      permissions: hostPermissions(paths, deps.env, deps.platform),
      plugin: hostPlugin,
      launcher: sessionLauncher(deps.env),
      models: hostModels,
      steps: hostSteps,
      userHooks: PLUGIN_HOOKS,
      pluginSkills: PLUGIN_SKILLS,
      moveFiles: hostMoveFiles(paths),
      account: hostAccount,
    };
  },
});
