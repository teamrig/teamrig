import type { StepTexts } from '../../../plugin-api/index.ts';

/** How Antigravity CLI does the steps its declaration lists, printed by `teamrig skills step <id>`. */
export const stepTexts: StepTexts<'host'> = {
  'host.hooks-file':
    "`teamrig setup hooks --host antigravity-cli` writes Antigravity CLI's `hooks.json` in `~/.gemini/config`. Each handler runs teamrig's kit launcher, which names no version, so a teamrig update leaves the hook lines as they are. Start a new Antigravity session after a write to load the hooks.",
  'host.skills-folder':
    "`teamrig setup skills --host antigravity-cli` copies teamrig's skills into `plugins/teamrig/skills` in `~/.gemini/config` and writes the `plugin.json` beside them that makes the folder a plugin Antigravity loads; the person's own `~/.gemini/config/skills` is never touched, and turning the plugin off in Antigravity survives a re-run. Antigravity reads its plugins when a session starts: start a new Antigravity session (or run `/skills reload`) after a copy to load the new skills.",
};
