import { join, resolve } from 'node:path';
import { repoVisibilityLookup } from "../../composition/repo-visibility.js";
import { isRecord } from "../../core/guards.js";
import { resolveKitHome } from "../../core/home.js";
import { fetchHttpClient } from "../../core/http.js";
import { query } from "../../core/git-run.js";
import { LOOKUP_TIMEOUT_MS, repoVisibility } from "../../public-text/visibility.js";
import { ghChildEnvOf, ghConfigDirOf, inertCommandOf } from "../gh-child.js";
import { teamPublicWordsOf } from "../public-words.js";
import { checkClient, clientRootOf } from "../../exec/client-integrity.js";
import { ClientInstalls, ShellPathSearch } from "../../exec/client-launch.js";
import { execGuardReply } from "../../hooks/exec-guard.js";
import { githubReposOf } from "../../hooks/gh-write-refusals.js";
import { remoteReposOf } from "../../hooks/gh-writes.js";
import { runBy } from "../agent-run.js";
import { sessionVariablesOf } from "../host.js";
import { guardHook } from "./hook-guard-command.js";
import { tabIdentityOf } from "./hook-tab-identity.js";
/**
 * The exec guard's reply: it refuses a `teamrig exec` review run as anyone but the tab's own session, and any
 * `teamrig exec` call through a client that is no install of this plugin, or one whose files differ from its build;
 * none when it lets the call go.
 */
export async function execGuardReplyOf(runtime, guard, event) {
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
function keptAnswersOf(text) {
    if (text === undefined) {
        return {};
    }
    const parsed = JSON.parse(text);
    return isRecord(parsed) ? Object.fromEntries(Object.entries(parsed).filter((entry) => typeof entry[1] === 'number')) : {};
}
/**
 * The public-text check's inputs when the team turned it on (#3599): the team's words from its roster and the owner's
 * `publicText`, a repository's visibility through its saved key with no prompt (core/http.ts, a short timeout), and a
 * file's text through the runtime's files. Off, or with no kit to read the roster from, the check does not run.
 */
async function publicTextEnvOf(runtime, guard) {
    const { kit, load } = guard;
    if (kit === undefined || load === undefined || load.status !== 'loaded' || !load.config.publicText.enabled) {
        return undefined;
    }
    const { config } = load;
    const words = await teamPublicWordsOf(runtime, kit, config);
    const configDir = ghConfigDirOf(resolveKitHome(runtime.env, runtime.userHome), runtime.platform);
    const childEnv = ghChildEnvOf(runtime.env, { configDir, inert: inertCommandOf(runtime.self.node) });
    const cacheFile = join(kit.paths.state, VISIBILITY_FILE);
    const deps = {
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
async function cappedTextOf(runtime, path) {
    const text = await runtime.files.readHead(path, TEXT_FILE_CAP + 1);
    return text === undefined || Buffer.byteLength(text) > TEXT_FILE_CAP ? undefined : text;
}
/**
 * PreToolUse on Bash and PowerShell: refuses a `teamrig exec` review (approve, refuse, escalate) run as anyone but the
 * tab's own session, any `teamrig exec` call through a client that is no install of this plugin, or one whose files
 * differ from its build, and every `teamrig owner` call, which acts as the owner.
 */
export const execGuard = guardHook(execGuardReplyOf);
