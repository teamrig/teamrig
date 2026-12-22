import { posix, win32 } from 'node:path';
import type { Env, HostDeps, HostPluginSkills } from '../../../plugin-api/index.ts';
import { hostPaths } from './paths.ts';

/**
 * teamrig's skills in OpenCode's config folder, under `skills/teamrig`.
 *
 * OpenCode discovers every `SKILL.md` below the config folder's `skills` folder, grouping folders included, and stops
 * at the folder that holds one. A folder of teamrig's own keeps the person's skills beside it untouched: a copy that
 * replaces its whole folder never touches theirs.
 */
export function opencodePluginSkills(env: Env, platform: HostDeps['platform']): HostPluginSkills {
  const path = platform === 'win32' ? win32 : posix;
  const paths = hostPaths(env, platform);
  return {
    host: 'opencode',
    folder: (userHome) => path.join(paths.skills(userHome), 'teamrig'),
    afterWrite: ['OpenCode reads its skills when a session starts: start a new OpenCode session to load the new ones'],
  };
}
