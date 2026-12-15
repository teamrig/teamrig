import { Roster } from '../config/roster.ts';
import type { KitConfig } from '../config/types.ts';
import type { TeamLook } from '../install/core-steps.ts';
import type { StatusReport, StatusSeat } from '../status/report.ts';
import { envSession } from './commands/hook-input.ts';
import { findTeam, openKit, type Kit } from './kit.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import { readStatus, seatOf } from './status.ts';

/** What a look for the run's team found: its kit, or the refusal a team command gives where there is none. */
export type KitLook = { readonly kind: 'found'; readonly team: string; readonly kit: Kit } | { readonly kind: 'none'; readonly refusal: RefusedError };

export async function lookForKit(runtime: CliRuntime): Promise<KitLook> {
  try {
    const { team } = await findTeam(runtime);
    return { kind: 'found', team, kit: await openKit(runtime, team) };
  } catch (error) {
    if (error instanceof RefusedError) {
      return { kind: 'none', refusal: error };
    }
    throw error;
  }
}

function teamLookOf(look: KitLook): TeamLook {
  return look.kind === 'none' ? { kind: 'none', why: look.refusal.message } : { kind: 'found', team: look.team, load: look.kit.load };
}

/**
 * The status report doctor opens with (status/report.ts): the line a session opens with, from the same report, with
 * the install and setup steps' results. A tab's seat is told by `$TEAMRIG_SESSION`; a plain terminal names none, so its
 * seat is unknown, not a problem.
 */
export async function doctorStatus(runtime: CliRuntime, look: KitLook): Promise<StatusReport> {
  if (look.kind === 'none') {
    return readStatus(runtime, { kind: 'none' }, teamLookOf(look));
  }
  const { kit } = look;
  const session = envSession(runtime);
  const seat: StatusSeat = kit.load.status !== 'loaded' || session === undefined ? { kind: 'unknown' } : seatOfNamed(kit.load.config, kit, session);
  return readStatus(runtime, { kind: 'team', team: look.team, seat }, teamLookOf(look), kit);
}

/** The seat `$TEAMRIG_SESSION` names: its session when the roster knows the name, else unbound. */
function seatOfNamed(config: KitConfig, kit: Kit, name: string): StatusSeat {
  const roster = new Roster(config, kit.paths.team, []);
  const found = roster.lookup(name);
  return seatOf(roster, config, found.ok ? found.id : undefined);
}
