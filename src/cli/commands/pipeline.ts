import type { TimeZone } from '../../core/zone.ts';
import { holderText, isHeavyShare, sharesCount, type HostShare, type LockState, type LockWaiter } from '../../delivery/host-lock.ts';
import { parseLedger, type LedgerRecord, type RefusalRecord } from '../../delivery/ledger.ts';
import { hostFloorMb, tabsText } from '../../delivery/memory-gate.ts';
import { CPU_READ_GAP_MS, idlePctBetween } from '../../delivery/cpu.ts';
import { holdersText, treeCpuDeltaMs, treeMb, type CommitCharge, type HostMemory, type MemoryHolder, type ProcessRow } from '../../delivery/memory.ts';
import type { FollowWaiter } from '../../delivery/follow-waits.ts';
import { deliveryPlaces } from '../../delivery/places.ts';
import { liveFreezes, parsePipelineFreezes, pipelineFreezeText, type HolderAlive } from '../../delivery/pipeline-freezes.ts';
import { minutesText } from '../../delivery/schedule.ts';
import { TabHolds, tabHoldsDir, type TabHold } from '../../sessions/tab-holds.ts';
import type { ParsedArgs } from '../args.ts';
import { followWaitsOf, hostLockOf } from '../delivery-ports.ts';
import { lineAdmissionOf } from '../line-admission.ts';
import { openTeamKit, requireConfig, teamZone } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

const MINUTE_MS = 60_000;

/** How far back REFUSED looks: a day, the span the pipeline trial compares day by day. */
export const REFUSED_SPAN_MS = 24 * 60 * MINUTE_MS;

/** The whole minutes from `fromIso` to `nowMs` as a short duration (`4m`, `1h05m`); none for a time ahead of now. */
function spanText(fromIso: string, nowMs: number): string {
  return minutesText(Math.max(0, Math.floor((nowMs - Date.parse(fromIso)) / MINUTE_MS)));
}

/** What a running step's process tree holds now, `rows` the host's processes; nothing when the host cannot list them. */
function useText(pid: number, rows: readonly ProcessRow[] | undefined): string {
  return rows === undefined ? '' : `, its tree uses ${treeMb(pid, rows)} MB`;
}

/** The pids of the steps running now: the lock's holder, when it holds a live lock, and each step sharing the host. */
function runningPids(state: LockState, shares: readonly HostShare[]): number[] {
  return [...(state.kind === 'held' ? [state.info.pid] : []), ...shares.map((share) => share.pid)];
}

/** What the host holds for its steps and tabs: the steps sharing it, and the tabs still loading (`TabHolds.held`). */
interface HostHolds {
  readonly shares: readonly HostShare[];
  readonly tabs: readonly TabHold[];
}

/**
 * What the host's CPU did: the share of its time idle over one gap of `CPU_READ_GAP_MS` (undefined when it did not
 * move), and the cores the running steps' trees kept busy between the two process lists (undefined when no step runs,
 * the host lists no processes or no CPU time, or the clock did not move on between the lists).
 */
interface CpuSpan {
  readonly idlePct: number | undefined;
  readonly cores: number | undefined;
}

/** What one look at the host read: its processes and its programs by memory held, from one list, its commit charge and its CPU. */
interface HostLook {
  readonly rows: readonly ProcessRow[] | undefined;
  readonly holders: readonly MemoryHolder[] | undefined;
  readonly commit: CommitCharge | undefined;
  readonly span: CpuSpan;
}

/** The CPU time the trees of `pids` used from the list `before` to `after`; undefined when either is unknown. */
function treesCpuMs(pids: readonly number[], before: readonly ProcessRow[] | undefined, after: readonly ProcessRow[] | undefined): number | undefined {
  if (before === undefined || after === undefined) {
    return undefined;
  }
  let total = 0;
  for (const pid of pids) {
    const ms = treeCpuDeltaMs(pid, before, after);
    if (ms === undefined) {
      return undefined;
    }
    total += ms;
  }
  return total;
}

/** What a list gave, and when it ended by the host's clock. */
interface TimedList<Listed> {
  readonly listed: Listed;
  readonly endedMs: number;
}

async function timed<Listed>(runtime: CliRuntime, list: () => Promise<Listed>): Promise<TimedList<Listed>> {
  const listed = await list();
  return { listed, endedMs: runtime.clock.now() };
}

/**
 * Looks at the host: its CPU time twice, `CPU_READ_GAP_MS` apart, since a test run fans out over every core in bursts
 * and one read alone shows no share; then its processes, its programs and its commit charge. Only while steps run are
 * the processes listed a first time, before the gap, for the CPU time their trees used since. On a full host a list
 * takes many seconds itself, so that time is divided by the clock's span between the two lists, never by the gap.
 */
async function lookAtHost(runtime: CliRuntime, pids: readonly number[]): Promise<HostLook> {
  const { memory, cpu } = runtime;
  const first = pids.length === 0 ? undefined : await timed(runtime, () => memory.processes());
  const cpuBefore = cpu.times();
  await runtime.sleep(CPU_READ_GAP_MS);
  const cpuAfter = cpu.times();
  const [last, commit] = await Promise.all([timed(runtime, () => memory.processesWithHolders()), memory.commit()]);
  const rows = last.listed?.rows;
  return { rows, holders: last.listed?.holders, commit, span: { idlePct: idlePctBetween(cpuBefore, cpuAfter), cores: first === undefined ? undefined : coresBetween(pids, first, { ...last, listed: rows }) } };
}

/** The cores the trees of `pids` kept busy between two lists; undefined when a list or the time between them is unknown. */
function coresBetween(pids: readonly number[], first: TimedList<readonly ProcessRow[] | undefined>, last: TimedList<readonly ProcessRow[] | undefined>): number | undefined {
  const usedMs = treesCpuMs(pids, first.listed, last.listed);
  const spanMs = last.endedMs - first.endedMs;
  return usedMs === undefined || spanMs <= 0 ? undefined : usedMs / spanMs;
}

/** HOST and, where the host lists its programs, the line of those holding the most memory. */
function hostLines(memory: HostMemory, floorMb: number, { shares, tabs }: HostHolds, pids: readonly number[], { rows, holders, commit, span }: HostLook): string[] {
  const hostMb = memory.totalMb();
  const keptMb = hostFloorMb(floorMb, hostMb);
  const kept = keptMb < floorMb ? `${keptMb} MB kept free (an eighth of the host, under delivery.queue.memoryFloorMb's ${floorMb})` : `${floorMb} MB kept free (delivery.queue.memoryFloorMb)`;
  const parts = [`${memory.freeMb()} MB free of ${hostMb} MB, ${kept}`];
  if (span.idlePct !== undefined) {
    parts.push(`CPU ${span.idlePct}% idle`);
  }
  if (commit !== undefined) {
    parts.push(`commit charge ${commit.usedMb} of ${commit.limitMb} MB`);
  }
  if (shares.length > 0) {
    const heldMb = shares.reduce((total, share) => total + share.reserveMb, 0);
    parts.push(`${heldMb} MB held for ${sharesCount(shares)}`);
  }
  if (tabs.length > 0) {
    const heldMb = tabs.reduce((total, tab) => total + tab.needMb, 0);
    parts.push(`${heldMb} MB held for ${tabsText(tabs.length)} still loading (${tabs.map((tab) => `${tab.team}/${tab.session}`).join(', ')})`);
  }
  if (pids.length > 0) {
    parts.push(rows === undefined ? "the running steps' trees unknown (the host lists no processes)" : `the running steps' trees use ${pids.reduce((total, pid) => total + treeMb(pid, rows), 0)} MB${span.cores === undefined ? '' : `, ${span.cores.toFixed(1)} cores`}`);
  }
  const named = holders === undefined ? undefined : holdersText(holders);
  return [`HOST ${parts.join('; ')}`, ...(named === undefined ? [] : [`  ${named}`])];
}

function runningLines(state: LockState, shares: readonly HostShare[], rows: readonly ProcessRow[] | undefined, nowMs: number, zone: TimeZone): string[] {
  const lines: string[] = [];
  switch (state.kind) {
    case 'held':
      lines.push(`  ${state.info.session} (${state.info.purpose}) holds the lock, for ${spanText(state.info.acquiredAt, nowMs)}${useText(state.info.pid, rows)}`);
      break;
    case 'stale':
      lines.push(`  the host lock is free: the lock of ${holderText({ kind: 'held', info: state.info }, zone)} is stale, and the next step removes it`);
      break;
    case 'unknown':
      lines.push(`  the host lock's holder is ${holderText(state, zone)}`);
      break;
    case 'free':
      break;
  }
  for (const share of shares) {
    const kind = isHeavyShare(share) ? ' as a heavy step' : '';
    lines.push(`  ${share.session} (${share.purpose}) shares the host${kind}, ${share.reserveMb} MB held for it, for ${spanText(share.acquiredAt, nowMs)}${useText(share.pid, rows)}`);
  }
  const count = runningPids(state, shares).length;
  return [`RUNNING ${count === 0 ? 'none' : count}`, ...lines];
}

/** One waiter in line, its place counted from 1: how long it has waited, and what its ticket says it waits on. */
function waiterLine(waiter: LockWaiter, place: number, nowMs: number, zone: TimeZone): string {
  const head = `  ${place}. ${waiter.session} (${waiter.purpose}) for ${spanText(waiter.arrivedAt, nowMs)}`;
  const on = waiter.waitingOn;
  if (on === undefined) {
    return `${head}: its ticket names no cause (before its first look, or an older teamrig)`;
  }
  return `${head}, on ${on.reason} since ${zone.minute(new Date(on.since))}: ${on.text}`;
}

/** One step still waiting on the tasks it follows (T3461): how long since it was queued, and what it waited on at its last look. */
function followLine(waiter: FollowWaiter, nowMs: number, zone: TimeZone): string {
  const head = `  ${waiter.session} (${waiter.purpose}) after ${waiter.follows.join(', ')}, for ${spanText(waiter.arrivedAt, nowMs)}`;
  const on = waiter.waitingOn;
  return on === undefined ? `${head}: before its first look` : `${head}, since ${zone.minute(new Date(on.since))}: ${on.text}`;
}

/** WAITING ON TASKS, only while a step waits on the tasks it follows: such a step holds no place in the line yet. */
function followLines(waiters: readonly FollowWaiter[], nowMs: number, zone: TimeZone): string[] {
  return waiters.length === 0 ? [] : [`WAITING ON TASKS ${waiters.length}`, ...waiters.map((waiter) => followLine(waiter, nowMs, zone))];
}

function isRecentRefusal(record: LedgerRecord, fromMs: number): record is RefusalRecord {
  return record.type === 'refusal' && Date.parse(record.endedAt) >= fromMs;
}

/** FROZEN: the pipeline freezes not yet ended, each saying whether it holds now; an unreadable file refuses every step. */
function frozenLines(text: string | undefined, path: string, nowMs: number, zone: TimeZone, alive: HolderAlive): string[] {
  const read = parsePipelineFreezes(text);
  if (read.kind === 'unreadable') {
    return [`FROZEN unknown: the pipeline freezes in ${path} are unreadable (${read.reason}), so every new step is refused`];
  }
  const live = liveFreezes(read.freezes, nowMs, alive);
  return [
    `FROZEN ${live.length === 0 ? 'none' : live.length}`,
    ...live.map((freeze) => `  ${pipelineFreezeText(freeze, zone)}${Date.parse(freeze.from) <= nowMs ? ', holding now' : ''}`),
  ];
}

function refusalLine(record: RefusalRecord, zone: TimeZone): string {
  const waited = spanText(record.queuedAt, Date.parse(record.endedAt));
  return `  ${zone.minute(new Date(record.endedAt))} ${record.session} (${record.what}) ${record.outcome} after ${waited}: ${record.reason}`;
}

/**
 * `teamrig pipeline`: the host's steps now, in one read, taking and removing nothing. HOST: free memory, RAM and the
 * floor, the share of CPU idle over `CPU_READ_GAP_MS` (T7734), the commit charge, the MB held for the steps sharing the host (by kind: heavy, small) and for the tabs still
 * loading (each named by its team and session), what the running steps' process trees use (MB, and the cores
 * their CPU time kept busy between the two process lists, where the host lists it), and the programs holding
 * the most memory. It lists every process twice while a step runs and once while none does (T8494). FROZEN: the pipeline freezes not yet ended (`teamrig pipeline freeze`), each marked when it holds
 * now. RUNNING: the lock's holder and each step sharing the
 * host (a heavy one named so), with its run time, the MB held for it and what its tree uses. WAITING: the line in the
 * order steps are let in (`HostLock.line`), each with how long it has waited and what its ticket says it waits on, with
 * that wait's numbers. WAITING ON TASKS, only while one does: the steps waiting on the tasks they follow (`--after`,
 * T3461) before they join the line, each with what it waited on at its last look. REFUSED: the queued steps of the last day that waited and
 * did not run, from the ledger. Exit 0.
 */
export async function pipeline(_args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const nowMs = runtime.clock.now();
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const { delivery } = config;
  const zone = teamZone(config, runtime);
  const places = deliveryPlaces(delivery, kit.paths);
  const lock = hostLockOf(runtime, places.hostLock, delivery.queue, config, lineAdmissionOf(runtime, kit, config), zone);
  const state = await lock.state();
  const shares = await lock.shares();
  const tabs = await new TabHolds(tabHoldsDir(places.hostLock), runtime).held();
  const pids = runningPids(state, shares);
  const look = await lookAtHost(runtime, pids);
  const line = await lock.line();
  const refused = parseLedger((await runtime.files.read(places.ledger)) ?? '').filter((record) => isRecentRefusal(record, nowMs - REFUSED_SPAN_MS));
  const lines = [
    ...hostLines(runtime.memory, delivery.queue.memoryFloorMb, { shares, tabs }, pids, look),
    ...frozenLines(await runtime.files.read(places.pipelineFreezes), places.pipelineFreezes, nowMs, zone, (pid) => runtime.sessionProcesses.alive(pid)),
    ...runningLines(state, shares, look.rows, nowMs, zone),
    `WAITING ${line.length === 0 ? 'none' : line.length}`,
    ...line.map((waiter, index) => waiterLine(waiter, index + 1, nowMs, zone)),
    ...followLines(await followWaitsOf(runtime, places.hostLock).list(), nowMs, zone),
    `REFUSED in the last 24h: ${refused.length === 0 ? 'none' : refused.length}`,
    ...refused.map((record) => refusalLine(record, zone)),
  ];
  lines.forEach((text) => runtime.out.stdout(text));
  return EXIT.ok;
}
