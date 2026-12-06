import { query } from '../../core/git-run.ts';
import { errorMessage } from '../../core/guards.ts';
import { checkClient, clientRootOf } from '../../exec/client-integrity.ts';
import { ClientInstalls, ShellPathSearch } from '../../exec/client-launch.ts';
import { execGuardReply, type TabIdentity } from '../../hooks/exec-guard.ts';
import { githubReposOf } from '../../hooks/gh-write-refusals.ts';
import { remoteReposOf } from '../../hooks/gh-writes.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { runBy } from '../agent-run.ts';
import { sessionVariablesOf } from '../host.ts';
import { rosterOf, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import type { GuardLoad } from './hook-guard-load.ts';
import { teamSessionOf } from './hook-input.ts';

/**
 * Who this tab runs as, for the exec guard: its team session and the roster to read a `--session` word with. It never
 * throws: a config or roster it cannot read leaves the tab unbound, so every review from it is refused, saying why.
 */
async function tabIdentityOf(runtime: CliRuntime, kit: Kit | undefined, hostSession: string | null): Promise<TabIdentity> {
  if (kit === undefined || kit.load.status !== 'loaded') {
    return { kind: 'unbound', why: 'the team config did not load' };
  }
  const { config } = kit.load;
  try {
    const roster = await rosterOf(runtime, kit, config);
    const session = await teamSessionOf(runtime, kit, roster, hostSession);
    if (session === undefined) {
      return { kind: 'unbound', why: 'this tab is not bound to a session of the team' };
    }
    const idOf = (name: string): string | undefined => {
      const found = roster.lookup(name);
      return found.ok ? found.id : undefined;
    };
    return { kind: 'bound', session, owner: config.register.ownerSource, idOf };
  } catch (error) {
    return { kind: 'unbound', why: `the guard could not read the roster (${errorMessage(error)})` };
  }
}

/**
 * The exec guard's reply: it refuses a `teamrig exec` review run as anyone but the tab's own session, and any
 * `teamrig exec` call through a client that is no install of this plugin, or one whose files differ from its build;
 * none when it lets the call go.
 */
export function execGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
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
