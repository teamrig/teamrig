import { RegisterPolicy } from "../register/policy.js";
import { Register } from "../register/register.js";
import { JsonlEventLog } from "../register/store.js";
import { posix, win32 } from 'node:path';
import { SkillDir, SkillFolders } from "../skills/store.js";
import { pathsIfKnown } from "./host.js";
import { installedPluginRoot } from "./plugin-root.js";
import { teamZone } from "./kit.js";
import { KitTreeNumbering } from "./tree-numbering.js";
import { KitTreeGoals } from "./tree-goals.js";
import { KitTreeTasks } from "./tree-tasks.js";
import { fileLockOf } from "./file-locks.js";
/**
 * The team's register on disk: its event log under the team's lock, judged by the team's policy; `above` is the parent
 * team's lead, who approves the lead's own work (T1140), for the commands that judge a wait or an approval of it.
 */
export function teamRegister(runtime, paths, config, above) {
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
export function skillCatalogOf(runtime, teamSkills) {
    const project = pathsIfKnown(runtime)?.projectSkills(runtime.cwd);
    const folders = [...new Set([teamSkills, ...(project === undefined ? [] : [project])])].map((folder) => new SkillDir(runtime.files, folder));
    const path = runtime.platform === 'win32' ? win32 : posix;
    const root = installedPluginRoot(runtime.self.script, path);
    return new SkillFolders(folders, root === undefined ? undefined : new SkillDir(runtime.files, path.join(root, PLUGIN_SKILLS)));
}
