import { chatWritePlacesOf } from '../../chat/places.ts';
import type { TeamPaths } from '../../core/home.ts';
import { ID_PATTERN } from '../../core/ids.ts';
import { deliveryWritePlacesOf } from '../../delivery/write-places.ts';
import { handoverWriteGuardReply } from '../../hooks/handover-write-guard.ts';
import { ownerProofFilesGuardReply } from '../../hooks/owner-proof-files-guard.ts';
import { passRecordGuardReply } from '../../hooks/pass-record-guard.ts';
import { stateWriteGuardReply, writesAFile } from '../../hooks/state-write-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { fileRoutesOf } from '../host.ts';
import { openKit, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { teamsFolderOf } from '../tree.ts';
import { teamGuardHook } from './hook-guard-command.ts';
import { guardLoadOf, type GuardLoad } from './hook-guard-load.ts';
import { tabIdentityOf } from './hook-tab-identity.ts';

/** A team of the kit home as the file-tool guards read it: its folders, and whether it is the tab's own. */
interface GuardedTeam {
  readonly paths: TeamPaths;
  readonly own: boolean;
}

/**
 * Every team under the kit home, the tab's own first. A team whose config does not load still has its folders, so a
 * broken config is no way around a guard.
 */
async function guardedTeamsOf(runtime: CliRuntime, kit: Kit | undefined): Promise<readonly GuardedTeam[]> {
  const own = kit?.paths.team;
  const others = (await runtime.files.list(teamsFolderOf(runtime))).filter((team) => ID_PATTERN.test(team) && team !== own);
  const teams = await Promise.all(others.map(async (team) => ({ paths: (await openKit(runtime, team)).paths, own: false })));
  return kit === undefined ? teams : [{ paths: kit.paths, own: true }, ...teams];
}

/**
 * The state write guard's reply for the tab's own team: a refusal of a file tool writing one of the delivery queue's own
 * files or a file of the team's chat folder (#2806); none when it lets the call go. The queue's places come from the
 * team's delivery config, its defaults when the config did not load, so a broken config is no way around it; a team
 * whose folders could not be opened has no places to guard.
 */
function ownStateWriteGuardReplyOf(guard: GuardLoad | undefined, event: HookEvent): HookReply | undefined {
  if (guard?.kit === undefined) {
    return undefined;
  }
  const delivery = guard.load?.status === 'loaded' ? guard.load.config.delivery : { queue: {} };
  return stateWriteGuardReply(event, deliveryWritePlacesOf(delivery, guard.kit.paths), chatWritePlacesOf(guard.kit.paths));
}

/**
 * The owner proof guard's reply for the teams given (T7863): a refusal of a file tool writing the owner-act log, the
 * nonce ledger or the enrolment record of one of them; none when it lets the call go.
 */
async function ownerProofFilesReplyOf(runtime: CliRuntime, teams: readonly TeamPaths[], event: HookEvent): Promise<HookReply | undefined> {
  return ownerProofFilesGuardReply(event, {
    cwd: runtime.cwd,
    platform: runtime.platform,
    canonical: (path) => runtime.worktrees.files.canonical(path),
    teams,
    fileRoutes: fileRoutesOf(runtime),
  });
}

/**
 * The handover write guard's reply (T6385): a refusal of a file tool's write in any team's handover folder but the
 * tab's own `<id>/<id>.md` in its own team's; none when it lets the call go. The tab's session is read only for a write
 * that lands in a handover folder.
 */
async function handoverWriteGuardReplyOf(runtime: CliRuntime, kit: Kit | undefined, teams: readonly GuardedTeam[], event: HookEvent): Promise<HookReply | undefined> {
  return handoverWriteGuardReply(event, {
    cwd: runtime.cwd,
    platform: runtime.platform,
    canonical: (path) => runtime.worktrees.files.canonical(path),
    folders: teams.map(({ paths, own }) => ({ folder: paths.handover, own })),
    session: async () => {
      const identity = await tabIdentityOf(runtime, kit, event.session ?? null);
      return identity.kind === 'bound' ? identity.session : undefined;
    },
    fileRoutes: fileRoutesOf(runtime),
  });
}

/**
 * The pass record guard's reply, as `hook pass-record-guard` and its member of `hook guards` both give it: a refusal
 * of a session's own write of a tree's pass record, else of a file tool's write of the delivery queue's own files or of
 * a team's chat folder (#2806), whose outbox speaks as that team's lead, or of a team's owner proof files (T7863), which
 * say what the owner's key signed, else of a file tool's write of a handover not the tab's own. Only a file tool's call
 * opens the team configs. The tab's own team is answered before any other team is opened, so another team that cannot be
 * opened never takes its refusal away.
 */
export async function passRecordGuardReplyOf(runtime: CliRuntime, event: HookEvent, guard: () => Promise<GuardLoad | undefined>): Promise<HookReply | undefined> {
  const passRecord = passRecordGuardReply(event, runtime.userHome, fileRoutesOf(runtime));
  if (passRecord !== undefined || !writesAFile(event)) {
    return passRecord;
  }
  const load = await guard();
  const ownPaths = load?.kit === undefined ? [] : [load.kit.paths];
  const own = ownStateWriteGuardReplyOf(load, event) ?? (await ownerProofFilesReplyOf(runtime, ownPaths, event));
  if (own !== undefined) {
    return own;
  }
  const teams = await guardedTeamsOf(runtime, load?.kit);
  const chats = teams.map(({ paths }) => chatWritePlacesOf(paths));
  const others = teams.filter((team) => !team.own).map(({ paths }) => paths);
  return (
    stateWriteGuardReply(event, ...chats) ??
    (await ownerProofFilesReplyOf(runtime, others, event)) ??
    (await handoverWriteGuardReplyOf(runtime, load?.kit, teams, event))
  );
}

/**
 * PreToolUse on Bash, PowerShell and the file-writing tools: refuses a session's own write of a tree's pass record,
 * a file tool's write of the delivery queue's own files, of a team's chat folder (#2806) or of its owner proof files
 * (T7863), files only teamrig's tools write, and a file tool's write of a handover not the tab's own. The state, owner
 * proof and handover checks ride this hook, already on the file tools, so an edit starts no extra hook process; only a
 * file tool's call opens the team configs.
 */
export const passRecordGuard = teamGuardHook((runtime, event) => passRecordGuardReplyOf(runtime, event, () => guardLoadOf(event.cwd, runtime)));
