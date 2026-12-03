import type { KitConfig } from '../config/types.ts';
import type { SessionAddress } from '../core/address.ts';
import type { TeamPaths } from '../core/home.ts';
import { RegisterPolicy } from '../register/policy.ts';
import { Register } from '../register/register.ts';
import { JsonlEventLog } from '../register/store.ts';
import { posix, win32 } from 'node:path';
import { SkillDir, SkillFolders } from '../skills/store.ts';
import { pathsIfKnown } from './host.ts';
import { installedPluginRoot } from './plugin-root.ts';
import { teamZone } from './kit.ts';
import type { CliRuntime } from './runtime.ts';
import { KitTreeNumbering } from './tree-numbering.ts';
import { KitTreeGoals } from './tree-goals.ts';
import { KitTreeTasks } from './tree-tasks.ts';
import { fileLockOf } from './file-locks.ts';

/**
 * The team's register on disk: its event log under the team's lock, judged by the team's policy; `above` is the parent
 * team's lead, who approves the lead's own work (T1140), for the commands that judge a wait or an approval of it.
 */
export function teamRegister(runtime: CliRuntime, paths: TeamPaths, config: KitConfig, above?: SessionAddress): Register {
  const { files, clock } = runtime;
  return new Register({
    team: paths.team,
    log: new JsonlEventLog(files, paths.events),
    mutex: fileLockOf(runtime, paths.eventsLock, config.lock),
    numbering: new KitTreeNumbering(runtime, paths.team, config),
    elsewhere: new KitTreeTasks(runtime, paths.team),
    goals: new KitTreeGoals(runtime, paths, config),
    clock,
    policy: new RegisterPolicy(config, above),
    skills: skillCatalogOf(runtime, paths.skills),
    autoArchive: config.register.autoArchive,
    zone: teamZone(config, runtime),
  });
}

/** The plugin's skills folder, below its root, as `setup skills` copies it. */
const PLUGIN_SKILLS = 'skills';

/**
 * The skills a status change may cite (#1290): the team's folder, the project's own where the host names it (for the
 * session's working folder), and the installed plugin's, so `--skill write-issue` or a repository's project skill is
 * no longer refused.
 */
export function skillCatalogOf(runtime: Pick<CliRuntime, 'files' | 'cwd' | 'self' | 'host' | 'env' | 'platform'>, teamSkills: string): SkillFolders {
  const project = pathsIfKnown(runtime)?.projectSkills(runtime.cwd);
  const folders = [...new Set([teamSkills, ...(project === undefined ? [] : [project])])].map((folder) => new SkillDir(runtime.files, folder));
  const path = runtime.platform === 'win32' ? win32 : posix;
  const root = installedPluginRoot(runtime.self.script, path);
  return new SkillFolders(folders, root === undefined ? undefined : new SkillDir(runtime.files, path.join(root, PLUGIN_SKILLS)));
}
