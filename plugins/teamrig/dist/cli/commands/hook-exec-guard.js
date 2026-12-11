import { query } from "../../core/git-run.js";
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
export function execGuardReplyOf(runtime, guard, event) {
    const by = runBy(runtime);
    return execGuardReply(event, {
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
/**
 * PreToolUse on Bash and PowerShell: refuses a `teamrig exec` review (approve, refuse, escalate) run as anyone but the
 * tab's own session, any `teamrig exec` call through a client that is no install of this plugin, or one whose files
 * differ from its build, and every `teamrig owner` call, which acts as the owner.
 */
export const execGuard = guardHook(execGuardReplyOf);
