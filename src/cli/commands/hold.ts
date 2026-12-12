import { LeadTree } from '../../config/lead-tree.ts';
import { decideHold, HoldLog, holdRefusalOf, holdText } from '../../sessions/hold.ts';
import { UsageError, requiredFlag, type ParsedArgs } from '../args.ts';
import { callerOf } from '../inputs.ts';
import { openTeamKit, requireConfig, rosterOf, sessionIdOf, teamZone } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { timeFlag } from './budget.ts';

/**
 * `hold [<leader>] --until <HH:MM|date> --reason "<why>"` and `hold [<leader>] --end --reason "<why>"` (T6838): a
 * leader holds its group, the lead's (the default) being the whole team but the lead, so the idle pass neither wakes nor
 * reopens those sessions for work until the end it names (src/sessions/hold.ts); `--end` ends the hold now. Given by
 * the leader itself or a leader above it, logged in `state/holds.jsonl`.
 */
export async function hold(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const [target, extra] = args.positionals;
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}"`);
  }
  const reason = requiredFlag(args.flags, 'reason').trim();
  if (reason === '') {
    throw new UsageError('--reason needs a reason');
  }
  const now = runtime.clock.now();
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'write');
  const zone = teamZone(config, runtime);
  const until = timeFlag(args.flags, 'until', { nowMs: now, zone });
  const roster = await rosterOf(runtime, kit, config);
  const nameOf = (each: string): string => roster.nameOf(each) ?? each;
  const tree = new LeadTree(config);
  const by = sessionIdOf(roster, callerOf(args.flags, runtime.env));
  const leader = target === undefined ? tree.lead : sessionIdOf(roster, target);
  const refusal = holdRefusalOf(tree, nameOf, by, leader);
  if (refusal !== undefined) {
    throw new RefusedError(refusal);
  }
  const end = args.switches.has('end');
  const decision = decideHold({ leader, until, end, reason, by, now }, zone);
  if (decision.kind === 'refused') {
    throw new RefusedError(decision.reason);
  }
  await new HoldLog(runtime.files, kit.paths.holds).append(decision.hold);
  runtime.out.stdout(`${end ? 'ENDED' : 'HELD'} ${holdText(decision.hold, nameOf, zone)}`);
  return EXIT.ok;
}
