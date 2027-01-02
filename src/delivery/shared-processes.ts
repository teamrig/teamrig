import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { type Files, nodeFiles } from '../core/files.ts';
import { type Clock, FileLock, type LockHold, type LockTimings, realSleep, systemClock } from '../core/lock.ts';
import { type Every, type HostMemory, type ProcessRow, watchMemory } from './memory.ts';

/**
 * The host's last process list, in the kit home beside the host lock, shared by every queued step's memory watch. Its
 * second format (T7734), apart from the first's `process-sample.txt`: every teamrig version on a host reads the one
 * sample by position, and a `ps` row has no start or commit to place its CPU time after, so the columns moved to a new
 * file that an older version never reads, which keeps its own.
 */
export const PROCESS_SAMPLE_FILE = 'process-sample-v2.txt';

/** The claim a step holds while it lists the processes for the others, beside the sample. */
export const PROCESS_SAMPLE_CLAIM_FILE = 'process-sample-v2.claim';

/** What a sample writes for a number its lister does not give. */
const UNKNOWN_CELL = '-';

/** A list of the host's processes; undefined when they cannot be listed. */
export type ProcessSource = () => Promise<readonly ProcessRow[] | undefined>;

/** Where the shared sample is kept, and the claim that lets one step at a time list for the others. */
export interface ProcessSharing {
  readonly file: string;
  readonly files: Pick<Files, 'read' | 'write'>;
  readonly clock: Pick<Clock, 'now'>;
  /** Taken without waiting (`FileLock.hold`): undefined while another step lists. */
  readonly claim: { hold(): Promise<LockHold | undefined> };
}

/**
 * How many sampling intervals old a sample may be and still stand in while another step lists: past it, a step lists
 * on its own rather than measure from a list that may predate its whole tree.
 */
const STAND_IN_INTERVALS = 3;

/**
 * A sample as written: a `taken <ms>` line, then a `<pid>,<parent>,<bytes>,<started ms>,<committed bytes>,<cpu ms>`
 * line per process, `-` for a number its lister does not give.
 */
export function sampleText(takenAt: number, rows: readonly ProcessRow[]): string {
  const cell = (value: number | undefined): string => (value === undefined ? UNKNOWN_CELL : String(value));
  const lines = rows.map((row) => [row.pid, row.parent, row.bytes, cell(row.startedMs), cell(row.committed), cell(row.cpuMs)].join(','));
  return [`taken ${takenAt}`, ...lines, ''].join('\n');
}

/** A whole number cell of a sample line; `-` is unknown (null), anything else is damage (undefined). */
function sampleCell(text: string): number | null | undefined {
  if (text === UNKNOWN_CELL) {
    return null;
  }
  const value = Number(text);
  return text !== '' && Number.isSafeInteger(value) ? value : undefined;
}

/** A sample line's row; undefined when it is not six cells with a known pid, parent and bytes. */
function sampleRowOf(line: string): ProcessRow | undefined {
  const cells = line.trim().split(',').map(sampleCell);
  if (cells.length !== 6 || cells.includes(undefined)) {
    return undefined;
  }
  const [pid, parent, bytes, startedMs, committed, cpuMs] = cells.map((cell) => (cell === null ? undefined : cell));
  if (pid === undefined || parent === undefined || bytes === undefined) {
    return undefined;
  }
  return {
    pid,
    parent,
    bytes,
    ...(startedMs === undefined ? {} : { startedMs }),
    ...(committed === undefined ? {} : { committed }),
    ...(cpuMs === undefined ? {} : { cpuMs }),
  };
}

/** A sample read back: when it was taken and its rows, a damaged line left out; undefined when its first line names no time. */
export function parseSample(text: string): { readonly takenAt: number; readonly rows: readonly ProcessRow[] } | undefined {
  const [first = '', ...lines] = text.split(/\r?\n/);
  const match = /^taken (\d+)$/.exec(first);
  if (match?.[1] === undefined) {
    return undefined;
  }
  return { takenAt: Number(match[1]), rows: lines.flatMap((line) => sampleRowOf(line) ?? []) };
}

/**
 * The host's processes as every queued step's memory watch reads them, listed once per `maxAgeMs` for the whole host
 * rather than once per running step (T6353): each list of every process costs the host CPU (a WMI query on Windows),
 * and ten running steps each listing every interval kept it busy. A sample younger than `maxAgeMs` is read back; an
 * older one is listed anew by the one step that takes the claim, which writes it for the rest. A step that finds the
 * claim held reads the older sample while it is under `STAND_IN_INTERVALS` intervals old, else lists on its own. Calls
 * that overlap in one process share one read or list. Any failure to read, claim or write the sample falls back to
 * `list`, so a watch never fails for the sharing.
 */
export function sharedProcessList(sharing: ProcessSharing, maxAgeMs: number, list: ProcessSource): ProcessSource {
  const { file, files, clock, claim } = sharing;
  const fromSample = async (): Promise<readonly ProcessRow[] | undefined> => {
    const text = await files.read(file);
    const sample = text === undefined ? undefined : parseSample(text);
    const age = sample === undefined ? undefined : clock.now() - sample.takenAt;
    if (sample !== undefined && age !== undefined && age >= 0 && age < maxAgeMs) {
      return sample.rows;
    }
    const hold = await claim.hold();
    if (hold === undefined) {
      const standsIn = sample !== undefined && age !== undefined && age >= 0 && age < STAND_IN_INTERVALS * maxAgeMs;
      return standsIn ? sample.rows : await list();
    }
    try {
      const rows = await list();
      if (rows !== undefined) {
        // A sample that cannot be written costs the others their reuse, never this step its rows.
        await files.write(file, sampleText(clock.now(), rows)).catch(() => undefined);
      }
      return rows;
    } finally {
      await hold.release();
    }
  };
  const shared = async (): Promise<readonly ProcessRow[] | undefined> => {
    try {
      return await fromSample();
    } catch {
      return await list();
    }
  };
  let inFlight: Promise<readonly ProcessRow[] | undefined> | undefined;
  return () => {
    inFlight ??= shared().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };
}

/**
 * `memory` whose watches sample the host's processes through one shared list per sampling interval
 * (`sharedProcessList`), so ten running steps list them about once an interval instead of ten times. Only the watches
 * share: a look at the processes outside a watch (`memory.processes`) still lists them fresh.
 */
export function sharedHostMemory(memory: HostMemory, sharing: ProcessSharing, every: Every): HostMemory {
  const sources = new Map<number, ProcessSource>();
  const sourceFor = (intervalMs: number): ProcessSource => {
    const known = sources.get(intervalMs);
    if (known !== undefined) {
      return known;
    }
    const made = sharedProcessList(sharing, intervalMs, () => memory.processes());
    sources.set(intervalMs, made);
    return made;
  };
  return {
    freeMb: () => memory.freeMb(),
    totalMb: () => memory.totalMb(),
    processes: () => memory.processes(),
    commit: () => memory.commit(),
    holders: () => memory.holders(),
    processesWithHolders: () => memory.processesWithHolders(),
    watch: (root, intervalMs) =>
      watchMemory({ freeMb: () => memory.freeMb(), totalMb: () => memory.totalMb(), processes: sourceFor(intervalMs), commit: () => memory.commit() }, root, intervalMs, every),
  };
}

/**
 * How long a step may hold the claim: a list takes seconds (a WMI query on a busy Windows host), so a claim this old
 * is a step that died mid-list, taken over. The claim is only ever tried, never waited on.
 */
export const PROCESS_CLAIM_TIMINGS: LockTimings = { ttlMs: 60_000, pollMs: 0, waitMs: 0 };

/** The sharing of this host's process sample, in the kit home on real files; `processes` tells whether a claim's holder runs. */
export function nodeProcessSharing(kitHome: string, processes: { alive(pid: number): boolean }): ProcessSharing {
  const files = nodeFiles(realSleep);
  const claim = new FileLock(join(kitHome, PROCESS_SAMPLE_CLAIM_FILE), PROCESS_CLAIM_TIMINGS, {
    files,
    clock: systemClock,
    sleep: realSleep,
    pid: process.pid,
    alive: (pid) => processes.alive(pid),
    newId: () => randomUUID(),
  });
  return { file: join(kitHome, PROCESS_SAMPLE_FILE), files, clock: systemClock, claim };
}
