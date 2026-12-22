import { ID_PATTERN } from '../../core/ids.ts';
import { deliveryWriteGuardReply, deliveryWritePlacesOf, writesAFile } from '../../hooks/delivery-write-guard.ts';
import { handoverWriteGuardReply, type HandoverFolder } from '../../hooks/handover-write-guard.ts';
import { passRecordGuardReply } from '../../hooks/pass-record-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { fileRoutesOf } from '../host.ts';
import { openKit, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { teamsFolderOf } from '../tree.ts';
import { teamGuardHook } from './hook-guard-command.ts';
import { guardLoadOf, type GuardLoad } from './hook-guard-load.ts';
import { tabIdentityOf } from './hook-tab-identity.ts';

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
 * tab's own `<id>/<id>.md` in its own team's; none when it lets the call go. The tab's session is read only for a write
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
    fileRoutes: fileRoutesOf(runtime),
  });
}

/**
 * The pass record guard's reply, as `hook pass-record-guard` and its member of `hook guards` both give it: a refusal
 * of a session's own write of a tree's pass record, else of a file tool's write of the delivery queue's own files
 * (T4265), else of a file tool's write of a handover not the tab's own (T6385). Only a file tool's call opens the team
 * config.
 */
export async function passRecordGuardReplyOf(runtime: CliRuntime, event: HookEvent, guard: () => Promise<GuardLoad | undefined>): Promise<HookReply | undefined> {
  const passRecord = passRecordGuardReply(event, runtime.userHome, fileRoutesOf(runtime));
  if (passRecord !== undefined || !writesAFile(event)) {
    return passRecord;
  }
  const load = await guard();
  return deliveryWriteGuardReplyOf(load, event) ?? (await handoverWriteGuardReplyOf(runtime, load, event));
}

/**
 * PreToolUse on Bash, PowerShell and the file-writing tools: refuses a session's own write of a tree's pass record,
 * a file tool's write of the delivery queue's own files (T4265), files only teamrig's tools write, and a file tool's
 * write of a handover not the tab's own (T6385). The delivery and handover checks ride this hook, already on the file
 * tools, so an edit starts no extra hook process; only a file tool's call opens the team config.
 */
export const passRecordGuard = teamGuardHook((runtime, event) => passRecordGuardReplyOf(runtime, event, () => guardLoadOf(event.cwd, runtime)));
