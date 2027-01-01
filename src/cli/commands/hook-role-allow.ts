import type { KitConfig } from '../../config/types.ts';
import { toJsonlLine } from '../../core/jsonl.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { anyRoleShips, ROLE_CAP_WINDOW_MS, roleAllowRecord, roleAllowReply, roleAllowsSince, roleCapReply, shipNearMissReply } from '../../hooks/service-role-allow.ts';
import { roleHolding } from '../../permissions/service-roles.ts';
import { isCappedCommand, MIGRATE_COMMAND } from '../../permissions/service-commands.ts';
import { shellRoleCallOf, shellShipNearMissOf } from '../../permissions/service-role-call.ts';
import type { ShipCallContext } from '../../permissions/ship-role-call.ts';
import type { HookEvent, HookReply, ShellCall } from '../../ports/host/index.ts';
import { migrateRowsFileOf, migrateWeightOf } from '../migrate-role-check.ts';
import { shipBranchOf, shipToolTest } from '../ship-role-check.ts';
import type { CommandTable } from '../../slash/plan.ts';
import { agedLogOf } from '../aged-logs.ts';
import { rosterOf, type Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { tabSessionOf } from '../tab-session.ts';
import { kitContextOf } from './hook-route-context.ts';

/**
 * The session the tab holds roles as (T2984, condition C1): the one area its every inbox mark names, on the roster, and
 * the same session the call names with its `--session`, which every role call carries, so a flag never lends a tab
 * another session's role; undefined otherwise.
 */
async function holderOf(runtime: CliRuntime, kit: Kit, config: KitConfig, hostSession: string, caller: string): Promise<string | undefined> {
  const roster = await rosterOf(runtime, kit, config);
  return tabSessionOf(runtime.files, kit.paths.inboxMarks, roster, hostSession, caller);
}

/**
 * The hint for a line that is no role call but a queued ship or merge of the team's ship tool off the role call's form
 * (#1468), when some role gives a ship or merge: context naming each failed condition, no verdict; else none.
 */
async function shipNearMissOf(shell: ShellCall, cwd: string | undefined, config: KitConfig, context: ShipCallContext): Promise<HookReply | undefined> {
  if (!anyRoleShips(config.serviceRoles)) {
    return undefined;
  }
  const failed = await shellShipNearMissOf(shell, context, cwd);
  return failed.length === 0 ? undefined : shipNearMissReply(failed);
}

/**
 * What a migrate of the rows file `target` weighs, by the checks its run makes. Those load here, at a migrate alone, so
 * no other call a guard judges waits for them.
 */
async function weightOf(runtime: CliRuntime, kit: Kit, config: KitConfig, target: string): Promise<number | undefined> {
  const { teamPostGate } = await import('../team-post-gate.ts');
  const gate = teamPostGate(await rosterOf(runtime, kit, config), config, new SecretScanner(config.register.secretPatterns));
  return migrateWeightOf(runtime.files, target, gate);
}

/**
 * The route-allow hook's reply to a service role's call: an allow when the tab's holder holds a role giving the
 * call's command, every guard passed it (`guardsPass`), a close or a migrate's issue rows fit under the role's
 * daily cap, a migrate reads its rows from one of the team's task folders (migrate-role-check.ts) and a ship or merge
 * runs the team's landed ship tool on the holder's own task branch (ship-role-check.ts); an ask of the owner past the
 * cap; a hint for a near-miss ship or merge (shipNearMissOf); else none, so the permission check decides. It answers only with the switch on and a config that loaded with no
 * issue from this release (a newer one's or a broken key's config gives no role), and only once the allow is logged:
 * the cap counts the log, so a log it cannot write lets nothing past, and a run that may not act once
 * (`CliRuntime.mayActOnce`) neither logs nor allows.
 */
export async function roleAllowReplyOf(runtime: CliRuntime, kit: Kit, event: HookEvent, cli: CommandTable, guardsPass: () => Promise<boolean>): Promise<HookReply | undefined> {
  const { load } = kit;
  if (load.status !== 'loaded' || load.issues.length > 0 || load.newerVersion !== undefined || load.config.prompts.routeAllow !== 'on') {
    return undefined;
  }
  const { config } = load;
  const hostSession = event.session;
  const shell = event.call;
  if (hostSession === undefined || shell?.kind !== 'shell' || shell.command === undefined) {
    return undefined;
  }
  const context = { ...kitContextOf(runtime, event, cli), repos: config.github.repos, isShipTool: shipToolTest(kit, config) };
  const call = await shellRoleCallOf(shell, context);
  if (call === undefined) {
    return shipNearMissOf(shell, event.cwd, config, context);
  }
  const holder = await holderOf(runtime, kit, config, hostSession, call.session);
  const role = holder === undefined ? undefined : roleHolding(config.serviceRoles, call.command, holder);
  if (holder === undefined || role === undefined) {
    return undefined;
  }
  // A ship is held to the holder's own task branch (C4) and logged by it, a migrate to a rows file in the team's task
  // files; a close counts one toward the cap (C6), a migrate each issue row of its file (T4606), so a file the allow
  // cannot weigh is left to the permission check.
  const migrates = call.command === MIGRATE_COMMAND;
  const target = 'ship' in call ? await shipBranchOf(runtime, kit, config, holder, call.ship) : migrates ? migrateRowsFileOf(kit.paths, call.target) : call.target;
  const count = target !== undefined && migrates ? await weightOf(runtime, kit, config, target) : undefined;
  if (target === undefined || (migrates && count === undefined) || !(await guardsPass())) {
    return undefined;
  }
  const log = agedLogOf(runtime, kit.paths, 'prompt-answers');
  const now = runtime.clock.now();
  const cap = config.prompts.serviceRoleDailyCap;
  const weight = count ?? 1;
  if (isCappedCommand(call.command) && roleAllowsSince((await log.read()) ?? '', role, now - ROLE_CAP_WINDOW_MS) + weight > cap) {
    return roleCapReply(role, cap, weight);
  }
  if (!runtime.mayActOnce()) {
    return undefined;
  }
  const acted = { command: call.command, target };
  const facts = { at: new Date(now), session: holder, hostSession, role, call: acted };
  await log.append(toJsonlLine(roleAllowRecord(count === undefined ? facts : { ...facts, count })));
  return roleAllowReply(role, acted);
}
