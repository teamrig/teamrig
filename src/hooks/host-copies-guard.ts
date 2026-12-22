import { posix, win32 } from 'node:path';
import type { FileRoutes } from '../ports/host/index.ts';
import { nativePathOf, samePathKey } from './path-spelling.ts';
import { readRouteOf } from './read-route.ts';
import { namesTeamFolder, type TeamFolderEnv } from './team-folder-line.ts';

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

export interface HostCopiesEnv extends TeamFolderEnv {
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

/** True when a shell line may write in a team's folder of host copies; `texts` are the line and its readings. */
export function namesHostCopies(texts: readonly string[], cwd: string, env: HostCopiesEnv): boolean {
  return namesTeamFolder({ path: COPIES_PATH, word: COPIES_WORD }, texts, cwd, env);
}

export function hostCopiesRefusalOf(reach: string, routes: FileRoutes | undefined): string {
  return (
    `teamrig host copies guard: ${reach}. The folder holds the checked copies of the terminal hosts the owner pinned, ` +
    `which teamrig runs, so only teamrig itself writes there. Read a file of it with ${readRouteOf(routes)}, and do not retry ` +
    'this or route around it: a copy that looks wrong goes to the lead.'
  );
}
