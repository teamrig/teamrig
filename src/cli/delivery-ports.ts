import { resolveReset } from '../budget/pace.ts';
import { weekUseAt } from '../budget/snapshot.ts';
import { readFolderWeek } from '../budget/week-summary.ts';
import type { BudgetConfig, PrioritiesConfig, HeadroomConfig, HostLoadConfig, KitConfig, QueueConfig } from '../config/types.ts';
import type { AdmissionRules, AdmissionSource } from '../delivery/admission.ts';
import { AdmitFile, admitFileOf } from '../delivery/admit-file.ts';
import { CpuCeiling } from '../delivery/cpu-ceiling.ts';
import { CpuGate, type CpuGateConfig } from '../delivery/cpu.ts';
import { FollowWaits } from '../delivery/follow-waits.ts';
import { FREEZES_LOCK_TTL_MS } from '../delivery/freeze-store.ts';
import { HeldWakes } from '../delivery/held-wakes.ts';
import { HostLock, type HostLockPorts } from '../delivery/host-lock.ts';
import { HostReadings } from '../delivery/host-readings.ts';
import { MemoryGate } from '../delivery/memory-gate.ts';
import { PIPELINE_FREEZES_LOCK_TTL_MS } from '../delivery/pipeline-freezes.ts';
import type { RequestSource } from '../delivery/process-request.ts';
import type { ResetTime } from '../delivery/schedule.ts';
import type { TimeZone } from '../core/zone.ts';
import { TabHolds, tabHoldsDir } from '../sessions/tab-holds.ts';
import type { CliRuntime } from './runtime.ts';

const MINUTE_MS = 60_000;

/** Takes a progress line. */
export type Say = (text: string) => void;

/**
 * Progress lines, each stamped with the time on the team's clock to the second (`2030-01-08 12:00:05 IST running: …`),
 * since a delivery command mostly runs in the background with its output in a log.
 */
export function logLineOf(runtime: Pick<CliRuntime, 'out' | 'clock'>, zone: TimeZone): Say {
  return (text) => runtime.out.stdout(`${zone.second(new Date(runtime.clock.now()))} ${text}`);
}

type LockRuntime = Pick<CliRuntime, 'files' | 'clock' | 'sleep' | 'pid' | 'sessionProcesses' | 'newId' | 'folderSignals' | 'timers' | 'out' | 'lines'>;

/** What the host lock runs on: the memory and CPU it gates steps by, besides what every lock needs. */
type HostLockRuntime = LockRuntime & Pick<CliRuntime, 'memory' | 'cpu'>;

/** What the host must have left for a step to start, whatever the step: its commit charge and its CPU. */
export interface HostRoomConfig {
  readonly open: { readonly headroom: Pick<HeadroomConfig, 'commitMaxPct'> };
  readonly host: Pick<HostLoadConfig, 'cpuMaxPct'>;
}

/** The host's CPU ceiling (`host.cpuMaxPct`), its files beside the host lock at `lockPath`, which every team on the host shares. */
export function cpuCeilingOf(runtime: Pick<CliRuntime, 'cpu' | 'files' | 'clock' | 'sleep'>, lockPath: string, { host }: Pick<HostRoomConfig, 'host'>): CpuCeiling {
  return new CpuCeiling(lockPath, host.cpuMaxPct, { cpu: runtime.cpu, files: runtime.files, clock: runtime.clock, sleep: runtime.sleep });
}

/** The wakes held while the host at `lockPath` has no CPU room ({@link cpuCeilingOf}). */
export function heldWakesOf(runtime: Pick<CliRuntime, 'cpu'> & LockRuntime, lockPath: string, room: Pick<HostRoomConfig, 'host'>): HeldWakes {
  const { files, clock, pid } = runtime;
  return new HeldWakes(lockPath, {
    files,
    clock,
    ceiling: cpuCeilingOf(runtime, lockPath, room),
    admit: new AdmitFile(admitFileOf(lockPath), { files, clock, pid, alive: (other) => runtime.sessionProcesses.alive(other) }),
    newId: () => runtime.newId(),
  });
}

/**
 * The host lock at `path`, held by this process for `delivery.queue.lockTtlMinutes`; a holder whose process ended is
 * stale. Every step that takes it or shares the host passes its memory gate first: free memory over
 * `delivery.queue.memoryFloorMb` plus the step's reserve (`heavyReserveMb` at least for a step that takes the lock),
 * and the commit charge under `open.headroom.commitMaxPct` with the reserve counted, the tabs still loading beside the
 * lock (`tabHoldsDir(path)`, written by `open`) holding their MB of both. Its line is ordered by the rules `admission`
 * gives at each look ({@link teamAdmissionOf}); a heavy step joins another
 * heavy one only while `delivery.queue.heavyIdleCpuPct` of the host's CPU is idle, and a step of one of
 * `delivery.queue.allCoreKinds` never another such step; no step starts while more than `host.cpuMaxPct` of the CPU is
 * used ({@link cpuCeilingOf}). A waiter's ticket says what it waits
 * on with the times on `zone`'s clock. A step that waits in line reads its request again from `requests`, when given
 * (T4082): a command that queues a step passes its team's (`teamRequestsOf`), one that only reads the line none.
 */
export function hostLockOf(
  runtime: HostLockRuntime,
  path: string,
  queue: Pick<QueueConfig, 'lockTtlMinutes' | 'memoryFloorMb' | 'heavyReserveMb' | keyof CpuGateConfig>,
  room: HostRoomConfig,
  admission: AdmissionSource,
  zone: TimeZone,
  requests?: RequestSource,
): HostLock {
  const tabs = new TabHolds(tabHoldsDir(path), runtime);
  const memory = new MemoryGate(runtime.memory, runtime.sleep, { floorMb: queue.memoryFloorMb, heavyReserveMb: queue.heavyReserveMb, commitMaxPct: room.open.headroom.commitMaxPct }, () => tabs.live());
  const cpu = new CpuGate(runtime.cpu, runtime.sleep, queue);
  const ceiling = cpuCeilingOf(runtime, path, room);
  return lockAt(runtime, path, queue.lockTtlMinutes * MINUTE_MS, zone, {
    memory,
    cpu,
    ceiling,
    heldWakes: heldWakesOf(runtime, path, room),
    admission,
    readings: new HostReadings({ memory: runtime.memory, cpu: runtime.cpu, clock: runtime.clock, sleep: runtime.sleep, ceiling }),
    ...(requests === undefined ? {} : { requests }),
    ...(runtime.lines === undefined ? {} : { lines: runtime.lines }),
  });
}

/** The `delivery.queue` keys that order the host lock's line. */
type AdmissionQueue = Pick<QueueConfig, 'admission' | 'agingMinutes' | 'memoryPassMinutes' | 'perSessionRunning' | 'maxHeavyParallel' | 'maxSmallParallel'>;

/** The rules the host lock's line is ordered by: `delivery.queue.admission` and its keys, a ticket naming no class counting as `priorities.defaultClass`. */
export function admissionRulesOf(queue: AdmissionQueue, focus: Pick<PrioritiesConfig, 'defaultClass'>): AdmissionRules {
  return {
    mode: queue.admission,
    agingMinutes: queue.agingMinutes,
    memoryPassMinutes: queue.memoryPassMinutes,
    perSessionRunning: queue.perSessionRunning,
    maxHeavyParallel: queue.maxHeavyParallel,
    maxSmallParallel: queue.maxSmallParallel,
    defaultClass: focus.defaultClass,
  };
}

/** The config keys the host lock's line is ordered by. */
export type LineConfig = Pick<KitConfig, 'delivery' | 'priorities'>;

/**
 * The admission rules of the config `reload` reads at each look, starting from `config`'s, the one the command
 * launched on (T2942): a step waits in line for hours, and one that kept its launch's rules never saw a raised
 * `maxHeavyParallel`. A read that gives no config (none found, or one that does not parse mid-edit) keeps the last
 * rules read, so a bad edit never reorders the line.
 */
export function teamAdmissionOf(config: LineConfig, reload: () => Promise<LineConfig | undefined>): AdmissionSource {
  let last = admissionRulesOf(config.delivery.queue, config.priorities);
  return {
    async rules() {
      const read = await reload();
      if (read !== undefined) {
        last = admissionRulesOf(read.delivery.queue, read.priorities);
      }
      return last;
    },
  };
}

/**
 * The lock the deploy freezes' writers share at `path`, held for a minute, since a write takes moments; it guards no
 * step, so no memory gate, and its line stays in arrival order.
 */
export function freezesLockOf(runtime: LockRuntime, path: string, zone: TimeZone): HostLock {
  return lockAt(runtime, path, FREEZES_LOCK_TTL_MS, zone, {});
}

/** The lock on the pipeline freezes at `path`, held for one read and write: like the deploy freezes' lock, no memory gate. */
export function pipelineFreezesLockOf(runtime: LockRuntime, path: string, zone: TimeZone): HostLock {
  return lockAt(runtime, path, PIPELINE_FREEZES_LOCK_TTL_MS, zone, {});
}

/**
 * What gates a lock that guards steps: the memory gate, the CPU gate for a heavy step, the rules its line is ordered
 * by, where a waiting step reads its request again, the readings its gates judge by, and the lines it shares with the
 * steps beside it: of steps that share a line, the readings of the first serve them all.
 */
type StepGates = Pick<HostLockPorts, 'memory' | 'cpu' | 'ceiling' | 'heldWakes' | 'admission' | 'requests' | 'readings' | 'lines'>;

/** The steps waiting on the tasks they follow (T3461), beside the host lock at `lockPath`. */
export function followWaitsOf(runtime: LockRuntime, lockPath: string): FollowWaits {
  return new FollowWaits(lockPath, {
    files: runtime.files,
    clock: runtime.clock,
    pid: runtime.pid,
    alive: (pid) => runtime.sessionProcesses.alive(pid),
    newId: () => runtime.newId(),
  });
}

function lockAt(runtime: LockRuntime, path: string, ttlMs: number, zone: TimeZone, gates: StepGates): HostLock {
  return new HostLock(path, ttlMs, {
    files: runtime.files,
    clock: runtime.clock,
    pid: runtime.pid,
    alive: (pid) => runtime.sessionProcesses.alive(pid),
    newId: () => runtime.newId(),
    zone,
    signals: runtime.folderSignals,
    timers: runtime.timers,
    tell: runtime.lines?.tell ?? ((text) => runtime.out.stderr(text)),
    ...gates,
  });
}

/** The next weekly token reset at each check: the one the status line last reported, else the one `budget.reset` sets; undefined when neither says. */
export function nextResetFrom(runtime: Pick<CliRuntime, 'files'>, budget: Pick<BudgetConfig, 'reset'>, snapshotDir: string): (nowMs: number) => Promise<ResetTime | undefined> {
  return async (nowMs) => {
    const fromStatus = weekUseAt(await readFolderWeek(runtime.files, snapshotDir, nowMs), nowMs)?.resetsAt;
    const at = resolveReset(nowMs, fromStatus, budget.reset);
    if (at === undefined) {
      return undefined;
    }
    return { at, source: at === fromStatus ? 'status line' : 'budget.reset config' };
  };
}
