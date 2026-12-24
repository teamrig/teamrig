import type { StepTexts } from '../../../plugin-api/index.ts';

/** How Claude Code does the steps its declaration lists, printed by `teamrig skills step <id>`. */
export const stepTexts: StepTexts<'host'> = {
  'host.rename':
    'In Claude Code, type `/rename <new name>` in the session to rename it. Then run `teamrig rename <id|name> <new-name>` so the register and the inbox follow the new name, and run the steps it prints.',
  'host.slim-setup':
    'Claude Code reads every CLAUDE.md on the path to the working folder and the user\'s `~/.claude/CLAUDE.md` at each start, and lists every skill\'s name and description. Keep CLAUDE.md to rules needed on every turn; move the rest into `.claude/rules/*.md` files with a `paths:` list in their frontmatter, which load only when a matching file is read, or into a skill. A skill only a person starts takes `disable-model-invocation: true` in its frontmatter, which keeps it out of the listing.',
  'host.denial-sources':
    "Claude Code refuses a tool call from four places: the `permissions` deny and ask rules in the settings files (`~/.claude/settings.json`, the project's `.claude/settings.json` and `.claude/settings.local.json`, and any managed settings), a PreToolUse hook's answer, the auto mode classifier, and the person's own answer to a prompt. `/permissions` lists the rules in force and the file each came from; the refusal's own text in the session names the hook or the classifier. Read these before changing any rule.",
  'host.see-app':
    "Claude Code sees a web page through Claude in Chrome: when the session's tool list has its browser tools, open a tab of your own, read the page and its console there, and leave the person's tabs alone, as that browser holds their sign-ins. When they are missing, ask the person once to install the Claude in Chrome extension in a Chromium browser and start the session with `claude --chrome` (or type `/chrome` in this one); it needs a direct Anthropic plan signed in with `/login`, and does not run under WSL, on an API key or through another provider. A desktop window: on macOS 14 or later, on a plan that has it, the person can turn on `computer-use` in `/mcp`; on Windows and Linux the CLI has no such tool, so use the app's own test driver. When neither fits, ask for an MCP server that reaches the app (`claude mcp add <name> -- <command>`), its package at an exact version the `security` skill has checked, or use a scripted browser from the project's own dev dependencies. What none of these reaches is a check by hand: say so, and never report it as seen.",
};
