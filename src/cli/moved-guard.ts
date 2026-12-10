import type { TeamMoved } from '../config/types.ts';
import type { TimeZone } from '../core/zone.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { actingTeamOf } from './acting-team.ts';
import type { ParsedArgs } from './args.ts';
import { openKit, teamZone } from './kit.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';

/**
 * The writes a frozen team still takes: the owner's own verbs that set and drop the mark, so a team marked by mistake
 * is thawed here and a mark is moved to another machine's name (T5476 design, close the old side), and `close`, so a
 * tab of the team left open, or started here before the mark, can still be shut (T6844).
 */
export const MOVED_TEAM_WRITES: ReadonlySet<string> = new Set(['team moved', 'team unmove', 'close']);
/** Why a write of a team moved to another machine is refused, and the two ways on. */
export function movedRefusal(team: string, moved: TeamMoved, zone: TimeZone): string {
  return (
    `team ${team} moved to ${moved.to} on ${zone.minute(new Date(moved.at))}: it is frozen here, so its writes are refused; ` +
    `work it on ${moved.to}, or the owner thaws it here with: teamrig team unmove ${team} --yes`
  );
}

/**
 * Refuses a write of the team the run acts for while `team.moved` marks it moved to another machine (T6037), so the
 * copy left behind for a rollback never works beside the moved one. A run for no team, one naming no team id (the
 * command's own usage error), or one whose config does not load, is left to the command: there is no mark to read.
 */
export async function refuseMovedTeam(args: ParsedArgs, runtime: CliRuntime): Promise<void> {
  if (MOVED_TEAM_WRITES.has(args.command)) return;
  const team = await actingTeamOf(args, runtime);
  if (team === undefined || !ID_PATTERN.test(team)) return;
  const { load } = await openKit(runtime, team);
  if (load.status !== 'loaded') return;
  const moved = load.config.team?.moved;
  if (moved !== undefined) {
    throw new RefusedError(movedRefusal(team, moved, teamZone(load.config, runtime)));
  }
}
