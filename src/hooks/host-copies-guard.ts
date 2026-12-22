import { posix, win32 } from 'node:path';
import type { FileRoutes } from '../ports/host/index.ts';
import { nativePathOf, samePathKey } from './path-spelling.ts';
import { readRouteOf } from './read-route.ts';
import { kitHomeOf } from './team-config-line.ts';

/**
 * Whether a session's call may write in a team's `terminal-hosts` folder (#2282), for the service-role guard: the
 * folder holds the checked copies of the team's pinned terminal hosts (`terminalHostsDir`), and a run may open a file
 * of its copy after the check of it, so a session's write there could change what runs past the owner's pin. A file
 * tool's path in the folder counts by any spelling that reaches it, and so does a shell line that names the folder
 * from where it may reach a team's, as a shell line's writes cannot be told from its reads. Like the config guard it
 * reads only the call: a glob or a variable for the folder's name, or a script the session writes, still reaches the
 * folder.
 */

/** The folder's name, or its 8.3 short name. */
const NAME = String.raw`(?:terminal-hosts|termin~\d+)`;

/** A team's folder of copies or a path in it, on a path in its compare form; a `:` starts a data stream of the folder. */
const COPIES_PATH = new RegExp(String.raw`(?:^|/)teams/+[^/]+/+${NAME}(?:[/:]|$)`, 'i');

/** The folder's name as a path segment of its own in a shell line, the trailing dots Windows drops included. */
const COPIES_WORD = new RegExp(String.raw`(?<![\w.-])${NAME}(?![\w-]|\.+[\w-])`, 'i');

/** A line that reaches a team's folder: a path into a `teams` folder, or the kit home by its name or its variable. */
const TEAM_REACH = /(?<![\w-])teams[\\/]|(?<![\w-])\.teamrig(?![\w-])|TEAMRIG_HOME/i;

/** A `teams` folder or one inside it, on a path in its compare form. */
const IN_TEAMS = /(?:^|\/)teams(?:\/|$)/i;

export interface HostCopiesEnv {
  /** The folder the hook runs in, against which a relative cwd resolves. */
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  /** The session's team config, whose kit home holds every team's folder; undefined when there is none. */
  readonly configPath: string | undefined;
  /** The real path of an existing path (links and case resolved), or undefined when nothing is there. */
  readonly canonical: (path: string) => Promise<string | undefined>;
}

/** The real path of a file there or not yet: the nearest folder above it that exists, resolved, and the rest as written. */
async function realPathOf(absolute: string, env: HostCopiesEnv): Promise<string> {
  const path = env.platform === 'win32' ? win32 : posix;
  for (let at = absolute; ; at = path.dirname(at)) {
    const real = await env.canonical(at);
    if (real !== undefined) {
      return path.join(real, path.relative(at, absolute));
    }
    if (path.dirname(at) === at) {
      return absolute;
    }
  }
}

/** True when a file tool's path is in a team's folder of host copies: by its spelling, or by its real path through a link. */
export async function isHostCopy(file: string, cwd: string, env: HostCopiesEnv): Promise<boolean> {
  const native = nativePathOf(file, env.platform);
  if (COPIES_PATH.test(samePathKey(native, cwd, env.platform))) {
    return true;
  }
  const absolute = (env.platform === 'win32' ? win32 : posix).resolve(cwd, native);
  return COPIES_PATH.test(samePathKey(await realPathOf(absolute, env), cwd, env.platform));
}

/**
 * True when a shell line may write in a team's folder of host copies: one run from inside the folder, or one naming
 * it with a team's folder in reach, which the line itself names or runs in. `texts` are the line and its readings.
 */
export function namesHostCopies(texts: readonly string[], cwd: string, env: HostCopiesEnv): boolean {
  const here = samePathKey(cwd, env.cwd, env.platform);
  if (COPIES_PATH.test(here)) {
    return true;
  }
  if (!texts.some((text) => COPIES_WORD.test(text))) {
    return false;
  }
  const atKitHome = env.configPath !== undefined && here === samePathKey(kitHomeOf(env.configPath, env.platform), env.cwd, env.platform);
  return atKitHome || IN_TEAMS.test(here) || texts.some((text) => TEAM_REACH.test(text));
}

export function hostCopiesRefusalOf(reach: string, routes: FileRoutes | undefined): string {
  return (
    `teamrig host copies guard: ${reach}. The folder holds the checked copies of the terminal hosts the owner pinned, ` +
    `which teamrig runs, so only teamrig itself writes there. Read a file of it with ${readRouteOf(routes)}, and do not retry ` +
    'this or route around it: a copy that looks wrong goes to the lead.'
  );
}
