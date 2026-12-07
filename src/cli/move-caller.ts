import type { KitConfig } from '../config/types.ts';
import { ID_PATTERN, ID_RULE } from '../core/ids.ts';
import { runBy } from './agent-run.ts';
import { UsageError, type ParsedArgs } from './args.ts';
import { callerOf, namedCallerOf } from './inputs.ts';
import { leadOnly, openKit, openTeamKit, requireConfig, rosterOf, type Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * Who runs a team move's command (T6716):
 * - `lead`: a named session, which must lead the team it runs for: `--team` when the command takes it, else the team
 *   found here; `kit` and `config` are that team's;
 * - `person`: no session is named and the run is the person's own (their terminal, the plugin's mod), so no team
 *   need be here: a fresh machine has none until the import writes one.
 */
export type MoveCaller = { readonly kind: 'lead'; readonly id: string; readonly kit: Kit; readonly config: KitConfig } | { readonly kind: 'person' };

/**
 * The caller of `team export` or `team import`, `what` naming what only the lead does. A named session takes the
 * lead's route, as every team command does; with none named, the person's own run needs no team or session, which an
 * agent's run or one on a host that tells the two apart by nothing never gets: those still need `--session`.
 */
export async function moveCallerOf(args: ParsedArgs, runtime: CliRuntime, what: string): Promise<MoveCaller> {
  const named = namedCallerOf(args.flags, runtime.env);
  if (named === undefined) {
    if (runBy(runtime).kind === 'person') {
      return { kind: 'person' };
    }
    callerOf(args.flags, runtime.env);
  }
  const kit = await kitOf(args, runtime);
  const config = requireConfig(kit, runtime, 'read');
  const id = leadOnly(await rosterOf(runtime, kit, config), named ?? callerOf(args.flags, runtime.env), what);
  return { kind: 'lead', id, kit, config };
}

/** The team a named session runs for: `--team` when given, else the one found here. */
async function kitOf(args: ParsedArgs, runtime: CliRuntime): Promise<Kit> {
  const team = args.flags.get('team');
  if (team === undefined) {
    return openTeamKit(runtime);
  }
  if (!ID_PATTERN.test(team)) {
    throw new UsageError(`--team "${team}" is not a team name (${ID_RULE})`);
  }
  return openKit(runtime, team);
}
