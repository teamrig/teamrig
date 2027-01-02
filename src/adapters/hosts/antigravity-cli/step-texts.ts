import type { StepTexts } from '../../../plugin-api/index.ts';

/** How Antigravity CLI does the steps its declaration lists, printed by `teamrig skills step <id>`. */
export const stepTexts: StepTexts<'host'> = {
  'host.hooks-file':
    "`teamrig setup hooks --host antigravity-cli` writes Antigravity CLI's `hooks.json` in `~/.gemini/config`. Each handler runs teamrig's kit launcher, which names no version, so a teamrig update leaves the hook lines as they are. Start a new Antigravity session after a write to load the hooks.",
  'host.skills-folder':
    "`teamrig setup skills --host antigravity-cli` copies teamrig's skills into `plugins/teamrig/skills` in `~/.gemini/config` and writes the `plugin.json` beside them that makes the folder a plugin Antigravity loads; the person's own `~/.gemini/config/skills` is never touched, and turning the plugin off in Antigravity survives a re-run. Antigravity reads its plugins when a session starts: start a new Antigravity session (or run `/skills reload`) after a copy to load the new skills.",
  'host.see-app':
    "Antigravity CLI sees a web page with `/browser <task>`, which drives the Chrome running on the same machine: work in a tab you opened, as that browser holds the person's sign-ins. It needs Chrome 144 or later, Node.js with `npx`, and remote debugging turned on at `chrome://inspect/#remote-debugging`; the person presses Allow in Chrome within 60 seconds. It fetches a package through `npx` when it runs, so have the `security` skill check that package first. When one of these is missing, ask the person once for that one step. A desktop window has no tool of its own here: ask the person once to add an MCP server that reaches it (`agy mcp add <name> <command>`, seen in `/mcp`), its package at an exact checked version, or use the app's own test driver. What none of these reaches is a check by hand: say so, and never report it as seen.",
};
