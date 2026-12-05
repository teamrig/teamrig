import type { ParsedArgs } from './args.ts';
import { lookForTeam } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/** The team the run acts for: `--team`, else the one its folder or `$TEAMRIG_TEAM` names; undefined for none. */
export async function actingTeamOf(args: ParsedArgs, runtime: CliRuntime): Promise<string | undefined> {
  const flag = args.flags.get('team') ?? args.common.get('team');
  if (flag !== undefined) return flag;
  const found = await lookForTeam(runtime);
  return found.kind === 'team' ? found.team : undefined;
}
