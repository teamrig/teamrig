import { LeadTree } from '../../config/lead-tree.ts';
import type { KitConfig } from '../../config/types.ts';
import { formatAddress } from '../../core/address.ts';
import { errorMessage } from '../../core/guards.ts';
import { commitsOf, protectedBranchesOf, pushGuardReply, pushToProtectedOf, shipToolsOf, skipHooksOf, trustedScriptsOf, type PushClearance } from '../../hooks/push-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { approvedTaskOf } from '../../register/approval.ts';
import { JsonlEventLog } from '../../register/store.ts';
import { rosterOf, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { leadAboveOf } from '../tree.ts';
import { guardHook } from './hook-guard-command.ts';
import type { GuardLoad } from './hook-guard-load.ts';
import { teamSessionOf } from './hook-input.ts';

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
    trustedTools: shipToolsOf(kit?.paths, load),
    commits: commitsOf(load),
    commitLog: runtime.commitLog,
    skipHooks: skipHooksOf(load),
    clearance: () => pushClearanceOf(runtime, kit, event.session ?? null),
  });
}

/** PreToolUse on Bash and PowerShell: asks before a push to a protected branch, refuses a force-push of one. */
export const pushGuard = guardHook(pushGuardReplyOf);
