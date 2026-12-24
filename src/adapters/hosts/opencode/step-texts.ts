import type { StepTexts } from '../../../plugin-api/index.ts';

/** How OpenCode does the steps its declaration lists, printed by `teamrig skills step <id>`. */
export const stepTexts: StepTexts<'host'> = {
  'host.hooks-file':
    "`teamrig setup hooks --host opencode` writes teamrig's bridge plugin into OpenCode's config folder under `plugins/teamrig/`, adds it to `opencode.json`, and writes the load stamp beside it. Restart OpenCode to load the plugin; from a terminal, `opencode reload` reloads the running server's configuration. A session already open is not guarded until it restarts.",
  'host.skills-folder':
    "`teamrig setup skills --host opencode` copies teamrig's skills into OpenCode's config folder's `skills/`; the project's `.opencode/skills/` and `.claude/skills/` are read too. This step is not built yet: it lands in the install and setup slice.",
  'host.see-app':
    "OpenCode's `browser` tools drive the browser its desktop app attaches: when the session's tool list has them, use a tab you opened, and keep it focused and visible for a screenshot. OpenCode's pages do not say the terminal has these tools, so when they are missing, ask the person once to open the project in the OpenCode desktop app, or to add a browser or screen server with `opencode mcp add <name> -- <command>` (or under `mcp.servers` in `opencode.json`), its package at an exact version the `security` skill has checked. A screenshot saved as PNG or JPEG can be looked at with the `read` tool, so a scripted browser from the project's own dev dependencies, or a desktop app's own test driver, works too. What none of these reaches is a check by hand: say so, and never report it as seen.",
};
