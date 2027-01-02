import { join, resolve } from 'node:path';
import { repoVisibilityLookup } from '../../composition/repo-visibility.ts';
import { isRecord } from '../../core/guards.ts';
import { resolveKitHome } from '../../core/home.ts';
import { fetchHttpClient } from '../../core/http.ts';
import { query } from '../../core/git-run.ts';
import type { PublicTextEnv } from '../../public-text/gh-check.ts';
import { LOOKUP_TIMEOUT_MS, repoVisibility, type VisibilityDeps } from '../../public-text/visibility.ts';
import { ghChildEnvOf, ghConfigDirOf, inertCommandOf } from '../gh-child.ts';
import { teamPublicWordsOf } from '../public-words.ts';
import { checkClient, clientRootOf } from '../../exec/client-integrity.ts';
import { ClientInstalls, ShellPathSearch } from '../../exec/client-launch.ts';
import { execGuardReply } from '../../hooks/exec-guard.ts';
import { githubReposOf } from '../../hooks/gh-write-refusals.ts';
import { remoteReposOf } from '../../hooks/gh-writes.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { runBy } from '../agent-run.ts';
import { sessionVariablesOf } from '../host.ts';
import type { CliRuntime } from '../runtime.ts';
import { homeClientOf } from './hook-home-client.ts';
import { guardHook } from './hook-guard-command.ts';
import type { GuardLoad } from './hook-guard-load.ts';
import { tabIdentityOf } from './hook-tab-identity.ts';

/**
 * The exec guard's reply: it refuses a `teamrig exec` review run as anyone but the tab's own session, and any
 * `teamrig exec` call through a client that is no install of this plugin, or one whose files differ from its build;
 * none when it lets the call go.
 */
export async function execGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  const by = runBy(runtime);
  const publicText = await publicTextEnvOf(runtime, guard);
  return execGuardReply(event, {
    ...(publicText === undefined ? {} : { publicText }),
    sessionVariables: sessionVariablesOf(runtime),
    agentMark: by.kind === 'agent' ? by.mark : undefined,
    cwd: runtime.cwd,
    home: runtime.userHome,
    identity: () => tabIdentityOf(runtime, guard.kit, event.session ?? null),
    installs: new ClientInstalls(clientRootOf(runtime.self.script), runtime.platform),
    homeClient: homeClientOf(runtime),
    search: new ShellPathSearch({ env: runtime.env, platform: runtime.platform, probe: runtime.probe }),
    checkClient: (root) => checkClient(root, runtime.files),
    ghWrites: {
      github: githubReposOf(guard.load),
      remotesOf: (dir) => {
        const listing = query(dir, ['remote', '-v']);
        return listing === undefined ? undefined : remoteReposOf(listing);
      },
      ghRepo: runtime.env['GH_REPO'],
    },
  });
}

/** Where the kept "private" visibility answers live, in the team's state folder. */
const VISIBILITY_FILE = 'public-text-visibility.json';

/** The kept answers a cache file holds: only `repo -> epoch ms` pairs, anything else read as none. */
function keptAnswersOf(text: string | undefined): Readonly<Record<string, number>> {
  if (text === undefined) {
    return {};
  }
  const parsed: unknown = JSON.parse(text);
  return isRecord(parsed) ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === 'number')) : {};
}

/**
 * The public-text check's inputs when the team turned it on (#3599): the team's words from its roster and the owner's
 * `publicText`, a repository's visibility through its saved key with no prompt (core/http.ts, a short timeout), and a
 * file's text through the runtime's files. Off, or with no kit to read the roster from, the check does not run.
 */
async function publicTextEnvOf(runtime: CliRuntime, guard: GuardLoad): Promise<PublicTextEnv | undefined> {
  const { kit, load } = guard;
  if (kit === undefined || load === undefined || load.status !== 'loaded' || !load.config.publicText.enabled) {
    return undefined;
  }
  const { config } = load;
  const words = await teamPublicWordsOf(runtime, kit, config);
  const configDir = ghConfigDirOf(resolveKitHome(runtime.env, runtime.userHome), runtime.platform);
  const childEnv = ghChildEnvOf(runtime.env, { configDir, inert: inertCommandOf(runtime.self.node) });
  const cacheFile = join(kit.paths.state, VISIBILITY_FILE);
  const deps: VisibilityDeps = {
    now: () => runtime.clock.now(),
    cache: {
      read: async () => keptAnswersOf(await runtime.files.read(cacheFile)),
      write: (entries) => runtime.files.write(cacheFile, `${JSON.stringify(entries)}\n`),
    },
    lookup: repoVisibilityLookup(runtime.credentials, childEnv, fetchHttpClient(LOOKUP_TIMEOUT_MS)),
  };
  return {
    words,
    visibility: (repo) => repoVisibility(repo, deps),
    readFile: (path, dir) => cappedTextOf(runtime, resolve(dir ?? runtime.cwd, path)),
  };
}

/** The most of a named text file the check reads: well over the body gh itself sends, so a longer file is no gh text. */
const TEXT_FILE_CAP = 1024 * 1024;

/**
 * A named text file's content, read only from a regular file and only up to the cap, so a pipe, a device or a huge
 * file the line names cannot hold the hook; a file past the cap reads as one the check cannot read.
 */
async function cappedTextOf(runtime: CliRuntime, path: string): Promise<string | undefined> {
  const text = await runtime.files.readHead(path, TEXT_FILE_CAP + 1);
  return text === undefined || Buffer.byteLength(text) > TEXT_FILE_CAP ? undefined : text;
}

/**
 * PreToolUse on Bash and PowerShell: refuses a `teamrig exec` review (approve, refuse, escalate) run as anyone but the
 * tab's own session, any `teamrig exec` call through a client that is no install of this plugin, or one whose files
 * differ from its build, and every `teamrig owner` call, which acts as the owner.
 */
export const execGuard = guardHook(execGuardReplyOf);
