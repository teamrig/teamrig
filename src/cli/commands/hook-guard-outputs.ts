import { basename, dirname, join } from 'node:path';
import { LeadTree } from '../../config/lead-tree.ts';
import type { KitConfig } from '../../config/types.ts';
import { formatAddress } from '../../core/address.ts';
import { query } from '../../core/git-run.ts';
import { errorMessage } from '../../core/guards.ts';
import { ID_PATTERN } from '../../core/ids.ts';
import { KIT_INSTALL_ENTRIES, KIT_OVERLAY_FOLDER, resolveKitHome } from '../../core/home.ts';
import { checkClient, clientRootOf } from '../../exec/client-integrity.ts';
import { ClientInstalls, ShellPathSearch } from '../../exec/client-launch.ts';
import { dbWriteGuardOf, dbWriteGuardReply } from '../../hooks/db-write-guard.ts';
import { deliveryWriteGuardReply, deliveryWritePlacesOf, writesAFile } from '../../hooks/delivery-write-guard.ts';
import { execGuardReply, type TabIdentity } from '../../hooks/exec-guard.ts';
import { githubReposOf } from '../../hooks/gh-write-refusals.ts';
import { remoteReposOf } from '../../hooks/gh-writes.ts';
import { handoverWriteGuardReply, type HandoverFolder } from '../../hooks/handover-write-guard.ts';
import { installGuardReply, type GuardedPlace } from '../../hooks/install-guard.ts';
import { packageGuardOf, packageGuardReply } from '../../hooks/package-guard.ts';
import { passRecordGuardReply } from '../../hooks/pass-record-guard.ts';
import { commitsOf, protectedBranchesOf, pushGuardReply, pushToProtectedOf, skipHooksOf, trustedScriptsOf, type PushClearance } from '../../hooks/push-guard.ts';
import { secretGuardOf, secretGuardReply, secretPatternsOf } from '../../hooks/secret-guard.ts';
import { serviceRoleGuardReply } from '../../hooks/service-role-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { approvedTaskOf } from '../../register/approval.ts';
import { JsonlEventLog } from '../../register/store.ts';
import { secretRulesOf } from '../../secret-guard/rules.ts';
import { diskScriptTexts } from '../../secret-guard/script-files.ts';
import { STAGING_FOLDER } from '../../team-move/import-apply.ts';
import { IMPORT_RECORD_PATH } from '../../team-move/import-writes.ts';
import { runBy } from '../agent-run.ts';
import { hookFilePlacesOf, secretFilesOf, sessionVariablesOf, skillFolderPlacesOf } from '../host.ts';
import { openKit, rosterOf, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { leadAboveOf, teamsFolderOf } from '../tree.ts';
import type { GuardLoad } from './hook-guard-load.ts';
import { teamSessionOf } from './hook-input.ts';

/**
 * The guards' replies to one call before it runs, each built from the hook's runtime and the team's config load the
 * same way its own hook builds it: none when the guard lets the call go, else the reply that refuses or notes. Shared
 * by each guard's hook and by any hook that must know every guard passed on the same call.
 */

/**
 * Under `pushToProtected: lead` or `gated`, what lets this tab's normal push to a protected branch through (T684): the
 * lead's own push, else a waiting task of its session's that a leader above it approved (T781), read lock-free from the
 * register. A child team's lead is no lead of the whole tree: its push needs the parent team's lead's approval (T1140).
 * It never throws: a register or tree it cannot read clears nothing, so the push is refused, saying why.
 */
async function pushClearanceOf(runtime: CliRuntime, kit: Kit | undefined, hostSession: string | null): Promise<PushClearance> {
  if (kit === undefined || kit.load.status !== 'loaded') {
    // Not reached: without a loaded config the guard asks (pushToProtectedOf), so it never reads the clearance.
    return { kind: 'none', approver: 'the lead', why: 'the team config did not load' };
  }
  const { config } = kit.load;
  const lead = config.roles.lead;
  const tree = new LeadTree(config);
  try {
    const roster = await rosterOf(runtime, kit, config);
    const session = await teamSessionOf(runtime, kit, roster, hostSession);
    if (session === undefined) {
      return { kind: 'none', approver: lead, why: 'this tab is not bound to a session of the team, so the guard cannot tell whose push it is' };
    }
    if (session === lead) {
      return leadClearanceOf(runtime, kit, config);
    }
    const { state } = await new JsonlEventLog(runtime.files, kit.paths.events).read();
    const approvers = tree.chainOf(session);
    const approved = approvedTaskOf(state.tasks.values(), session, approvers);
    return approved === undefined
      ? { kind: 'none', approver: approvers[0] ?? lead, why: approvers.length > 1 ? `neither ${approvers.join(' nor ')} has approved a waiting task of ${session}'s` : `${lead} has approved no waiting task of ${session}'s` }
      : { kind: 'approved', by: approved.by, task: approved.task.id };
  } catch (error) {
    return { kind: 'none', approver: lead, why: `the guard could not read the register (${errorMessage(error)})` };
  }
}

/**
 * The lead's own push: cleared on a root team; on a child team (T1140), only by a waiting task of the lead's that the
 * parent team's lead approved, as `<team>/<id>`. A parent with no config to read clears nothing: whoever approves is
 * unknown. Throws when the tree or register cannot be read; the caller refuses.
 */
async function leadClearanceOf(runtime: CliRuntime, kit: Kit, config: KitConfig): Promise<PushClearance> {
  const lead = config.roles.lead;
  const parent = config.team?.parent;
  if (parent === undefined) {
    return { kind: 'lead', lead };
  }
  const above = await leadAboveOf(runtime, kit.paths.team, config);
  if (above === undefined) {
    return { kind: 'none', approver: `the lead of team ${parent}`, why: `team ${parent}, the parent team, has no config to name its lead` };
  }
  const approver = formatAddress(above);
  const { state } = await new JsonlEventLog(runtime.files, kit.paths.events).read();
  const approved = approvedTaskOf(state.tasks.values(), lead, [approver]);
  return approved === undefined
    ? { kind: 'none', approver, why: `${approver}, the lead of the parent team, has approved no waiting task of ${lead}'s` }
    : { kind: 'approved', by: approved.by, task: approved.task.id };
}

/** The push guard's reply: it asks before a push to a protected branch and refuses a force-push of one; none when it lets the call go. */
export function pushGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  const { kit, load } = guard;
  return pushGuardReply(event, {
    cwd: runtime.cwd,
    home: runtime.userHome,
    repo: runtime.git,
    protectedBranches: protectedBranchesOf(load),
    pushToProtected: pushToProtectedOf(load),
    trustedScripts: trustedScriptsOf(load),
    commits: commitsOf(load),
    commitLog: runtime.commitLog,
    skipHooks: skipHooksOf(load),
    clearance: () => pushClearanceOf(runtime, kit, event.session ?? null),
  });
}

/**
 * The package guard's reply: it refuses, or asks about, a package runner that would fetch and run a package ad hoc,
 * an install of a version the registry does not vouch for, and a package-manager call that would rewrite node_modules
 * through a link; none when it lets the call go.
 */
export function packageGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  return packageGuardReply(event, {
    ...packageGuardOf(guard.load),
    cwd: runtime.cwd,
    home: runtime.userHome,
    files: runtime.files,
    tree: runtime.worktrees.files,
    registry: runtime.packageRegistry,
    clock: runtime.clock,
  });
}

/**
 * The db-write guard's reply: it asks about, or refuses as `dbWriteGuard.writes` says, a line that writes to a database
 * by hand, so the owner sees counts or a preview first; none when it lets the call go.
 */
export function dbWriteGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  return dbWriteGuardReply(event, {
    ...dbWriteGuardOf(guard.load),
    cwd: runtime.cwd,
    home: runtime.userHome,
    files: runtime.files,
  });
}

/** The secret guard's reply: it refuses, or asks about, a call that would print a secret or whose text holds one; none when it lets the call go. */
export function secretGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): HookReply | undefined {
  const config = secretGuardOf(guard.load);
  return secretGuardReply(event, {
    cwd: runtime.cwd,
    rules: secretRulesOf(config, runtime.userHome, runtime.platform, secretFilesOf(runtime), secretPatternsOf(guard.load)),
    secretReads: config.secretReads,
    writes: config.writes,
    scripts: diskScriptTexts(),
  });
}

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

/**
 * The service-role guard's reply (T2984): a refusal of a session's `roles grant` or `revoke`, and of its own write of
 * an owner-gated key in any team's config; none when it lets the call go. The config path comes from the kit even
 * when its config cannot be loaded, so a broken config is no way around it; the file is read again at each call.
 */
export function serviceRoleGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<HookReply | undefined> {
  return serviceRoleGuardReply(event, {
    cwd: runtime.cwd,
    home: runtime.userHome,
    platform: runtime.platform,
    configPath: guard.kit?.load.path,
    readConfig: (path) => runtime.files.read(path),
    canonical: (path) => runtime.worktrees.files.canonical(path),
  });
}

/**
 * The delivery write guard's reply (T4265): a refusal of a file tool writing one of the queue's own files; none when
 * it lets the call go. Its places come from the team's delivery config, its defaults when the config did not load, so
 * a broken config is no way around it; a team whose folders could not be opened has no places to guard.
 */
export function deliveryWriteGuardReplyOf(guard: GuardLoad | undefined, event: HookEvent): HookReply | undefined {
  if (guard?.kit === undefined) {
    return undefined;
  }
  const delivery = guard.load?.status === 'loaded' ? guard.load.config.delivery : { queue: {} };
  return deliveryWriteGuardReply(event, deliveryWritePlacesOf(delivery, guard.kit.paths));
}

/**
 * Every team's handover folder under the kit home (T6385), the tab's own team's marked own. A team whose config does
 * not load still has its folder, so a broken config is no way around the guard.
 */
async function handoverFoldersOf(runtime: CliRuntime, kit: Kit | undefined): Promise<HandoverFolder[]> {
  const own = kit?.paths.team;
  const others = (await runtime.files.list(teamsFolderOf(runtime))).filter((team) => ID_PATTERN.test(team) && team !== own);
  const folders = await Promise.all(others.map(async (team) => ({ folder: (await openKit(runtime, team)).paths.handover, own: false })));
  return kit === undefined ? folders : [{ folder: kit.paths.handover, own: true }, ...folders];
}

/**
 * The handover write guard's reply (T6385): a refusal of a file tool's write in any team's handover folder but the
 * tab's own `<id>.md` in its own team's; none when it lets the call go. The tab's session is read only for a write
 * that lands in a handover folder.
 */
export async function handoverWriteGuardReplyOf(runtime: CliRuntime, guard: GuardLoad | undefined, event: HookEvent): Promise<HookReply | undefined> {
  const kit = guard?.kit;
  return handoverWriteGuardReply(event, {
    cwd: runtime.cwd,
    platform: runtime.platform,
    canonical: (path) => runtime.worktrees.files.canonical(path),
    folders: await handoverFoldersOf(runtime, kit),
    session: async () => {
      const identity = await tabIdentityOf(runtime, kit, event.session ?? null);
      return identity.kind === 'bound' ? identity.session : undefined;
    },
  });
}

/**
 * The pass record guard's reply, as `hook pass-record-guard` and its member of `hook guards` both give it: a refusal
 * of a session's own write of a tree's pass record, else of a file tool's write of the delivery queue's own files
 * (T4265), else of a file tool's write of a handover not the tab's own (T6385). Only a file tool's call opens the team
 * config.
 */
export async function passRecordGuardReplyOf(runtime: CliRuntime, event: HookEvent, guard: () => Promise<GuardLoad | undefined>): Promise<HookReply | undefined> {
  const passRecord = passRecordGuardReply(event);
  if (passRecord !== undefined || !writesAFile(event)) {
    return passRecord;
  }
  const load = await guard();
  return deliveryWriteGuardReplyOf(load, event) ?? (await handoverWriteGuardReplyOf(runtime, load, event));
}

/**
 * The import record of each team in the kit's teams folder (T5950): an undo removes the files it lists at the sha256
 * it names, so only `team import` writes it, never a session.
 */
async function importRecordPlacesOf(runtime: CliRuntime): Promise<GuardedPlace[]> {
  const teamsFolder = teamsFolderOf(runtime);
  const [folder, name] = [dirname(IMPORT_RECORD_PATH), basename(IMPORT_RECORD_PATH)];
  return (await runtime.files.list(teamsFolder)).map((team) => ({
    folder: join(teamsFolder, team, folder),
    entries: [name],
    what: `team ${team}'s import record`,
    writer: '`teamrig team import --write` writes it',
  }));
}

/**
 * The install guard's reply (T5278): a refusal of a session's own write of teamrig's install in the kit home (its
 * versions, `current`, bin and records, and the overlay's packages), of a shipped host's hook files or of a team's
 * import record; none when it
 * lets the call go. It reads no team config, so a broken or missing one is no way around it.
 */
export async function installGuardReplyOf(runtime: CliRuntime, event: HookEvent): Promise<HookReply | undefined> {
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const install: GuardedPlace = {
    folder: kitHome,
    entries: KIT_INSTALL_ENTRIES,
    what: 'the teamrig install',
    writer: 'run `teamrig` from PATH, whose install and upgrade write it',
  };
  // A session's file or link there would ride into a team folder with the import's teams (T6023 C1).
  const staging: GuardedPlace = {
    folder: kitHome,
    entries: [STAGING_FOLDER],
    what: "teamrig team import's staging folder",
    writer: '`teamrig team import --write` writes it',
  };
  // Every wrapped AI CLI session loads the overlay's native packages from there (T6118 D6).
  const overlay: GuardedPlace = {
    folder: kitHome,
    entries: [KIT_OVERLAY_FOLDER],
    what: "the task view overlay's packages",
    writer: '`teamrig overlay install --yes` writes it',
  };
  return installGuardReply(event, {
    cwd: runtime.cwd,
    home: runtime.userHome,
    platform: runtime.platform,
    variables: runtime.env,
    places: [install, staging, overlay, ...hookFilePlacesOf(runtime), ...skillFolderPlacesOf(runtime), ...(await importRecordPlacesOf(runtime))],
    canonical: (path) => runtime.worktrees.files.canonical(path),
  });
}

/**
 * Every Bash guard's answer for one call, as plugins/teamrig/hooks/hooks.json runs them on PreToolUse Bash: push,
 * package, exec, db-write, service-role, install, secret and pass-record. One list, so a check that must know they
 * all passed (the route allow, a queued step's re-check) never misses a guard its hook runs.
 */
export async function bashGuardAnswersOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): Promise<readonly (HookReply | undefined)[]> {
  const answers = await Promise.all([
    pushGuardReplyOf(runtime, guard, event),
    packageGuardReplyOf(runtime, guard, event),
    execGuardReplyOf(runtime, guard, event),
    dbWriteGuardReplyOf(runtime, guard, event),
    serviceRoleGuardReplyOf(runtime, guard, event),
    installGuardReplyOf(runtime, event),
  ]);
  return [...answers, secretGuardReplyOf(runtime, guard, event), passRecordGuardReply(event)];
}
