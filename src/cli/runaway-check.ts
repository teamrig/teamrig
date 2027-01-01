import { KIT_NAME } from '../core/home.ts';
import type { Runaway } from '../open/runaway-census.ts';
import { inScope, type CleanupScope } from './commands/cleanup-census.ts';
import { leftBecause, readRunaways, runawayOwner, runawayText } from './runaway-reading.ts';
import type { CliRuntime } from './runtime.ts';
import type { KitTree } from './tree.ts';
import type { UnownedWarning } from './unowned.ts';

function adviceText(runaway: Runaway, lead: CleanupScope): string {
  const left = leftBecause(runaway);
  const owner = runawayOwner(runaway);
  if (left === undefined && owner !== undefined && !inScope(owner, lead)) {
    const who = owner.kind === 'session' ? "that session or its team's lead" : "the root team's lead";
    return `it is not yours to end: ${who} ends it with ${KIT_NAME} cleanup runaway --yes`;
  }
  return left === undefined
    ? `${KIT_NAME} cleanup runaway lists it, and --yes ends it`
    : `${KIT_NAME} cleanup runaway leaves it alone, as ${left}, so look at it yourself`;
}

/**
 * RUNAWAY (T7645), for `check`: each process on this host over `cpuMinutes` of CPU time that no queued step runs and
 * that an AI CLI, a shell whose starter is gone or no starter holds, as `cleanup runaway` lists them. It takes the CPU
 * every session on the machine shares, and often outlives the session that started it, so it goes to the lead,
 * whose scope (`lead`) says whether the advice is to end it or names who may. The key
 * holds the root's start where the listing gives one, so a later runaway under a reused id is told anew. It names no
 * config key: an open task about the check itself would then cover every runaway. A limit of 0 lists no process, and
 * runaways that cannot be told flag nothing: `cleanup runaway` says why.
 */
export async function runawayWarnings(runtime: CliRuntime, tree: KitTree, cpuMinutes: number, lead: CleanupScope): Promise<UnownedWarning[]> {
  if (cpuMinutes === 0) {
    return [];
  }
  const reading = await readRunaways(runtime, tree, cpuMinutes);
  if (reading.kind === 'failed') {
    return [];
  }
  return reading.runaways.map((runaway) => {
    const { info, startedMs } = runaway.root;
    return {
      key: `runaway ${info.pid}${startedMs === undefined ? '' : ` ${startedMs}`}`,
      source: 'the runaway check [register.check.runawayCpuMinutes]',
      text: `RUNAWAY ${runawayText(runaway)}; ${adviceText(runaway, lead)}`,
    };
  });
}
