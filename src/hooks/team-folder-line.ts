import { samePathKey } from './path-spelling.ts';
import { kitHomeOf } from './team-config-line.ts';

/**
 * Whether a shell line may reach a folder teamrig keeps in each team's folder, for the guards that hold one (the
 * terminal host copies, #2282; the chat notices, #2806). A shell line's writes cannot be told from its reads, so a line
 * that names the folder from where it may reach a team's counts, and so does any line run from inside it. It reads only
 * the call: a glob or a variable for the folder's name still reaches the folder.
 */

/** A folder teamrig keeps in each team's folder, as a guard looks for it. */
export interface TeamFolder {
  /** The folder in a team's folder or a path in it, on a path in its compare form. */
  readonly path: RegExp;
  /** The folder's name in a shell line, a path segment of its own. */
  readonly word: RegExp;
}

export interface TeamFolderEnv {
  /** The folder the hook runs in, against which a relative cwd resolves. */
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  /** The session's team config, whose kit home holds every team's folder; undefined when there is none. */
  readonly configPath: string | undefined;
}

/** A line that reaches a team's folder: a path into a `teams` folder, or the kit home by its name or its variable. */
const TEAM_REACH = /(?<![\w-])teams[\\/]|(?<![\w-])\.teamrig(?![\w-])|TEAMRIG_HOME/i;

/** A `teams` folder or one inside it, on a path in its compare form. */
const IN_TEAMS = /(?:^|\/)teams(?:\/|$)/i;

/**
 * True when a shell line may write in a team's `folder`: one run from inside it, or one naming it with a team's folder
 * in reach, which the line itself names or runs in. `texts` are the line and its readings.
 */
export function namesTeamFolder(folder: TeamFolder, texts: readonly string[], cwd: string, env: TeamFolderEnv): boolean {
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
