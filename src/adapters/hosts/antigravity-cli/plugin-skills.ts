/**
 * teamrig's skills in an Antigravity CLI plugin folder of teamrig's own, `~/.gemini/config/plugins/teamrig`.
 *
 * Antigravity reads a skill only one level below a `skills/` folder, so Codex's nested `skills/teamrig/<skill>` would
 * not load; and `~/.gemini/config/skills/` holds the person's own skills, which a copy that replaces its whole folder
 * must never touch. A folder below `plugins/` that holds a `plugin.json` is one plugin, enabled by default, whose
 * `skills/<skill>/SKILL.md` all load; whether it is on is kept in the person's `config.json`, never in the plugin, so a
 * rewrite keeps their choice (Antigravity's own plugins.md and skills.md, shipped with agy 1.5.x).
 */

import { posix, win32 } from 'node:path';
import type { HostDeps, HostPluginSkills } from '../../../plugin-api/index.ts';

const PLUGIN_FOLDER = 'teamrig';
/** The manifest that makes the folder a plugin; its `name` is the one the person sees in the plugin list. */
const MANIFEST = 'plugin.json';
const MANIFEST_TEXT = `${JSON.stringify({ name: 'teamrig' }, null, 2)}\n`;

/** The Antigravity CLI port of the person's skills folder. */
export function antigravityPluginSkills(platform: HostDeps['platform']): HostPluginSkills {
  const path = platform === 'win32' ? win32 : posix;
  const pluginRoot = (userHome: string): string => path.join(userHome, '.gemini', 'config', 'plugins', PLUGIN_FOLDER);
  return {
    host: 'antigravity-cli',
    folder: (userHome) => path.join(pluginRoot(userHome), 'skills'),
    markers: (userHome) => [{ path: path.join(pluginRoot(userHome), MANIFEST), text: MANIFEST_TEXT }],
    afterWrite: ['Antigravity reads its plugins when a session starts: start a new Antigravity session (or run /skills reload) to load the new skills'],
  };
}
