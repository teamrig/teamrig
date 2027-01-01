import { isShell } from '../push-guard/launchers.ts';
import { launchOf, type Launch } from './launcher-census.ts';
import { lineageOf, type ListedProcess, type ProcessInfo, type SessionProcessCheck } from './session-processes.ts';

/**
 * The least share of one core, on average since its start, a runaway uses. A loop competing for the cores of a full host
 * gets well under a whole one, so this sits just over the busiest long-lived program seen that is none (0.22, 12-24).
 */
export const RUNAWAY_CORE_SHARE = 0.25;

/** How a runaway hangs in the process tree: under an AI CLI, under a shell whose starter is gone, or with its own starter gone. */
export type RunawayReach = 'ai-cli' | 'orphaned-shell' | 'starter-gone';

/** A queued step that runs now: the process that runs it and when it took its share of the host. */
export interface RunningStep {
  readonly pid: number;
  readonly sinceMs: number;
}

export interface Runaway {
  /** The process to end: the topmost shell of the line under the AI CLI, else the topmost process. Ending the hot one alone lets a loop above it start the next. */
  readonly root: ListedProcess;
  /** The processes over the limit under `root`, `root` itself included when it is one. */
  readonly hot: readonly ListedProcess[];
  readonly reach: RunawayReach;
  /** The AI CLI process it runs under; undefined unless `reach` is `ai-cli`. */
  readonly aiCliPid: number | undefined;
  /** What the nearest launcher above that AI CLI runs: the session the runaway is of; undefined where no launcher runs it. */
  readonly launch: Launch | undefined;
  /**
   * Whether `cleanup runaway --yes` may end it, for a caller whose it is: it came from a session's AI CLI or a shell, and
   * is no queued step's as far as the listing can tell. An AI CLI no launcher runs is a person's own, so what it started is only told.
   */
  readonly endable: boolean;
}

export interface RunawayCensusInput {
  readonly listed: readonly ListedProcess[];
  readonly nowMs: number;
  readonly cpuLimitMs: number;
  readonly isSessionProcess: SessionProcessCheck;
  readonly steps: readonly RunningStep[];
}

/** The first process of a POSIX host, which adopts each process whose starter ended. */
const ADOPTER_PID = 1;

/** Windows lists the time its cores were idle as the CPU time of this process, which is no program. */
const IDLE_PID = 0;

/** How long a process has run: its age where the listing gives one (`ps`), else the time since its start; undefined where it gives neither. */
function ageOf({ ageMs, startedMs }: ListedProcess, nowMs: number): number | undefined {
  return ageMs ?? (startedMs === undefined ? undefined : nowMs - startedMs);
}

/** Whether `entry` is over the CPU limit and has used enough of a core since its start; false where the listing does not say. */
function isHot(entry: ListedProcess, nowMs: number, cpuLimitMs: number): boolean {
  const ageMs = ageOf(entry, nowMs);
  return entry.cpuMs !== undefined && ageMs !== undefined && entry.cpuMs >= cpuLimitMs && entry.cpuMs >= ageMs * RUNAWAY_CORE_SHARE;
}

/** Where `line` hangs, with the part of it a runaway may take in, hot process first; undefined for a program of the system or the desktop. */
function placeOf(line: readonly ProcessInfo[], isSessionProcess: SessionProcessCheck): { readonly reach: RunawayReach; readonly own: readonly ProcessInfo[] } | undefined {
  const aiCli = line.findIndex((info) => isSessionProcess(info));
  if (aiCli > 0) {
    return { reach: 'ai-cli', own: line.slice(0, aiCli) };
  }
  const own = line.filter((info) => info.pid !== ADOPTER_PID);
  const top = own.at(-1);
  if (top !== undefined && isShell(top.name)) {
    return { reach: 'orphaned-shell', own };
  }
  return own.length === 1 ? { reach: 'starter-gone', own } : undefined;
}

/** What the nearest launcher in `above`, the starters of an AI CLI, runs. */
function launchAbove(above: readonly ProcessInfo[]): Launch | undefined {
  for (const { name, commandLine } of above) {
    const launch = launchOf(name, commandLine);
    if (launch !== undefined) {
      return launch;
    }
  }
  return undefined;
}

/**
 * Every runaway in `listed`, by its root: a process over the CPU limit that no queued step runs, and that is no AI CLI,
 * nor a launcher, nor a process an AI CLI runs under (its terminal and shells). One whose line ends at a live program
 * other than an AI CLI or a shell is that program's own business and is left out.
 *
 * A queued step's processes can lose their line too (Git for Windows' bash forks through stubs that exit), so a
 * runaway with a broken line that started while a step now runs may be that step's: it is told, never `endable`.
 */
export function runawayCensus({ listed, nowMs, cpuLimitMs, isSessionProcess, steps }: RunawayCensusInput): readonly Runaway[] {
  const byPid = new Map(listed.map((entry) => [entry.info.pid, entry]));
  const stepPids = new Set(steps.map((step) => step.pid));
  const aiClis = listed.filter((entry) => isSessionProcess(entry.info));
  const spared = new Set(aiClis.flatMap((entry) => lineageOf(entry.info.pid, listed).map((info) => info.pid)));
  const runaways = new Map<number, Runaway>();
  for (const entry of listed) {
    const { info } = entry;
    if (info.pid === IDLE_PID || !isHot(entry, nowMs, cpuLimitMs) || spared.has(info.pid) || launchOf(info.name, info.commandLine) !== undefined) {
      continue;
    }
    const line = lineageOf(info.pid, listed);
    const place = line.some(({ pid }) => stepPids.has(pid)) ? undefined : placeOf(line, isSessionProcess);
    if (place === undefined) {
      continue;
    }
    // A shell an AI CLI runs under is no part of the runaway, so the root is the topmost process below any of those.
    const own = place.own.filter(({ pid }) => !spared.has(pid));
    const rootInfo = own.findLast(({ name }) => isShell(name)) ?? own.at(-1);
    const root = rootInfo === undefined ? undefined : byPid.get(rootInfo.pid);
    if (root === undefined) {
      continue;
    }
    const known = runaways.get(root.info.pid);
    if (known !== undefined) {
      runaways.set(root.info.pid, { ...known, hot: [...known.hot, entry] });
      continue;
    }
    // An age is cut to whole seconds, so a start reckoned from it is at most one late, which errs towards not endable.
    const rootAgeMs = ageOf(root, nowMs);
    const maybeStep = steps.some(({ sinceMs }) => rootAgeMs === undefined || nowMs - rootAgeMs >= sinceMs);
    const launch = place.reach === 'ai-cli' ? launchAbove(line.slice(place.own.length + 1)) : undefined;
    runaways.set(root.info.pid, {
      root,
      hot: [entry],
      reach: place.reach,
      aiCliPid: place.reach === 'ai-cli' ? line[place.own.length]?.pid : undefined,
      launch,
      endable: launch !== undefined || (place.reach === 'orphaned-shell' && !maybeStep),
    });
  }
  return [...runaways.values()];
}
