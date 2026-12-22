import type { StepTexts } from '../../../plugin-api/index.ts';

/** How OpenCode does the steps its declaration lists, printed by `teamrig skills step <id>`. */
export const stepTexts: StepTexts<'host'> = {
  'host.hooks-file':
    "`teamrig setup hooks --host opencode` writes teamrig's bridge plugin into OpenCode's config folder under `plugins/teamrig/`, adds it to `opencode.json`, and writes the load stamp beside it. Restart OpenCode to load the plugin; from a terminal, `opencode reload` reloads the running server's configuration. A session already open is not guarded until it restarts.",
  'host.skills-folder':
    "`teamrig setup skills --host opencode` copies teamrig's skills into OpenCode's config folder under `skills/teamrig/`, beside the person's own skills; the project's `.opencode/skills/` and `.claude/skills/` are read too. Start a new OpenCode session to load the new skills.",
};
