import { samePathKey } from "./path-spelling.js";
import { kitHomeOf } from "./team-config-line.js";
/** A line that reaches a team's folder: a path into a `teams` folder, or the kit home by its name or its variable. */
const TEAM_REACH = /(?<![\w-])teams[\\/]|(?<![\w-])\.teamrig(?![\w-])|TEAMRIG_HOME/i;
/** A `teams` folder or one inside it, on a path in its compare form. */
const IN_TEAMS = /(?:^|\/)teams(?:\/|$)/i;
/**
 * True when a shell line may write in a team's `folder`: one run from inside it, or one naming it with a team's folder
 * in reach, which the line itself names or runs in. `texts` are the line and its readings.
 */
export function namesTeamFolder(folder, texts, cwd, env) {
    const here = samePathKey(cwd, env.cwd, env.platform);
    if (folder.path.test(here)) {
        return true;
    }
    if (!texts.some((text) => folder.word.test(text))) {
        return false;
    }
    const atKitHome = env.configPath !== undefined && here === samePathKey(kitHomeOf(env.configPath, env.platform), env.cwd, env.platform);
    return atKitHome || IN_TEAMS.test(here) || texts.some((text) => TEAM_REACH.test(text));
}
