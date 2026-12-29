import { hostLockOf as hostLockPathOf } from '../delivery/places.ts';
import { lineageOf, type ListedProcess } from '../open/session-processes.ts';
import { runawayCensus, type Runaway, type RunningStep } from '../open/runaway-census.ts';
import { ownerOfLaunch, ownerText, type Owner } from './commands/cleanup-census.ts';
import { hostLockOf } from './delivery-ports.ts';
import { sessionProcessCheckOf } from './host.ts';
import { teamZone } from './kit.ts';
import { lineAdmissionOf } from './line-admission.ts';
import type { CliRuntime } from './runtime.ts';
import type { KitTree, TreeTeam } from './tree.ts';

const MINUTE_MS = 60_000;

/** The runaway processes of this host with the listing they were read from, or why they cannot be told. */
export type RunawayReading =
  | { readonly kind: 'read'; readonly runaways: readonly Runaway[]; readonly listed: readonly ListedProcess[] }
  | { readonly kind: 'failed'; readonly why: string };

/** The steps running on this host, or why some cannot be told. */
type StepsReading = { readonly kind: 'read'; readonly steps: readonly RunningStep[] } | { readonly kind: 'failed'; readonly why: string };

/** A team whose host lock is read. */
type LockTeam = Pick<TreeTeam, 'kit' | 'config'>;

/**
 * The queued steps running now under every host lock of this machine's teams: a team may set its own
 * `delivery.queue.lockPath`, and a step under a lock left unread would pass for a runaway. A step that set its share
 * aside (`teamrig step-away`) still runs, so it counts too. A team whose config cannot be read may keep a lock nobody
 * here knows of, and a lock file that cannot be read names no holder, so either fails the whole reading.
 */
async function runningSteps(runtime: CliRuntime, { teams, leftOut }: KitTree): Promise<StepsReading> {
  const unread = [...leftOut].filter(([, load]) => load.status !== 'missing').map(([team]) => team);
  if (unread.length > 0) {
    return { kind: 'failed', why: `the config of ${unread.join(', ')} cannot be read, so its queued steps cannot be told from a runaway` };
  }
  const locks = new Map<string, LockTeam>();
  for (const team of teams.values()) {
    const path = hostLockPathOf(team.config.delivery.queue, team.kit.paths);
    locks.set(path, locks.get(path) ?? team);
  }
  const steps: RunningStep[] = [];
  for (const [path, { kit, config }] of locks) {
    const lock = hostLockOf(runtime, path, config.delivery.queue, config.open.headroom, lineAdmissionOf(runtime, kit, config), teamZone(config, runtime));
    const state = await lock.state();
    if (state.kind === 'unknown') {
      return { kind: 'failed', why: `the host lock ${path} cannot be read, so its queued step cannot be told from a runaway` };
    }
    const held = state.kind === 'held' ? [state.info] : [];
    const running = [...held, ...(await lock.shares()), ...(await lock.asideShares())];
    steps.push(...running.map(({ pid, acquiredAt }) => ({ pid, sinceMs: Date.parse(acquiredAt) })));
  }
  return { kind: 'read', steps };
}

/**
 * The runaways of this host over `cpuMinutes` of CPU time, as `check` flags and `cleanup runaway` ends them. The steps
 * are read before the processes, so one that ends in between still covers what the listing shows of it. The line this
 * process itself runs on is left out, as ending it would end the reader.
 */
export async function readRunaways(runtime: CliRuntime, tree: KitTree, cpuMinutes: number): Promise<RunawayReading> {
  const running = await runningSteps(runtime, tree);
  if (running.kind === 'failed') {
    return running;
  }
  const listed = await runtime.sessionProcesses.list();
  if (listed === undefined) {
    return { kind: 'failed', why: "the host's processes could not be listed" };
  }
  const runaways = runawayCensus({
    listed,
    nowMs: runtime.clock.now(),
    cpuLimitMs: cpuMinutes * MINUTE_MS,
    isSessionProcess: sessionProcessCheckOf(runtime),
    steps: running.steps,
  });
  const own = new Set(lineageOf(runtime.pid, listed).map(({ pid }) => pid));
  return { kind: 'read', runaways: runaways.filter(({ root }) => !own.has(root.info.pid)), listed };
}

/**
 * Whose a runaway is, for the scope `cleanup` weighs: the session's whose launcher runs its AI CLI, or none's, the root
 * lead's, once what started it is gone. Undefined under an AI CLI no launcher runs, which is no session's.
 */
export function runawayOwner({ reach, launch }: Runaway): Owner | undefined {
  if (launch !== undefined) {
    return ownerOfLaunch(launch);
  }
  return reach === 'ai-cli' ? undefined : { kind: 'none' };
}

/** Why a runaway is only told, never ended, whoever asks; undefined for one `cleanup runaway --yes` ends for whose it is. */
export function leftBecause({ endable, reach }: Runaway): string | undefined {
  if (endable) {
    return undefined;
  }
  switch (reach) {
    case 'ai-cli':
      return "no teamrig launcher runs its AI CLI, so it is no session's";
    case 'orphaned-shell':
      return 'a queued step that runs now may have started it';
    case 'starter-gone':
      return 'no AI CLI or shell is known to have started it';
  }
}

function reachText({ reach, aiCliPid }: Runaway): string {
  switch (reach) {
    case 'ai-cli':
      return `under the AI CLI at pid ${aiCliPid ?? '?'}`;
    case 'orphaned-shell':
      return 'under a shell whose starter is gone';
    case 'starter-gone':
      return 'its starter is gone';
  }
}

/** A runaway in one line: its root, whose it is, where it hangs and the CPU time of each hot process. No command line, which may hold a secret. */
export function runawayText(runaway: Runaway): string {
  const hot = runaway.hot.map(({ info, cpuMs }) => `pid ${info.pid} ${info.name} used ${Math.round((cpuMs ?? 0) / MINUTE_MS)} min of CPU`);
  const owner = runawayOwner(runaway);
  return `pid ${runaway.root.info.pid} ${runaway.root.info.name} ${owner === undefined ? '(no session)' : ownerText(owner)}, ${reachText(runaway)}: ${hot.join(', ')}`;
}
