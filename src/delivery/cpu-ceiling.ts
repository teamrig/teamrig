import { isRecord } from '../core/guards.ts';
import type { Files } from '../core/files.ts';
import { parseObject, VERSION_FIELD } from '../core/jsonl.ts';
import type { Clock, Sleep } from '../core/lock.ts';
import { CPU_READ_GAP_MS, idlePctBetween, type CpuTimes, type HostCpu } from './cpu.ts';

/**
 * The shortest span a stored sample is compared over, so one short spike neither holds nor frees every start. A new
 * sample is stored only once the newest is this old: stored at every read, callers a second apart would leave none
 * old enough to compare with.
 */
export const MIN_WINDOW_MS = 10_000;

/** The longest span: an older sample tells of a load that may be long gone. */
export const MAX_WINDOW_MS = 60_000;

/**
 * How long a start stays listed: as long as a window reaches back from its reading, and once more, as that reading may
 * have waited for the admit file before it is used.
 */
const START_KEPT_MS = 2 * MAX_WINDOW_MS;

/** The format of both files; any other reads as no file. */
const FORMAT = 1;

/** What a start is expected to load until a reading shows it. */
export interface CpuStart {
  /** The cores it is counted at: a heavy step's workers, else {@link LIGHT_START}'s. */
  readonly cores: number;
  /** A heavy step: one reading admits at most one. */
  readonly heavy: boolean;
}

/** A tab, a wake, a light merge or a small step: an estimate, not a measure. */
export const LIGHT_START: CpuStart = { cores: 1, heavy: false };

/** A heavy step that runs `workers` processes at once. */
export function heavyStart(workers: number): CpuStart {
  return { cores: workers, heavy: true };
}

/** The host's counters at one moment, and the cores they were summed over. */
interface CpuSample extends CpuTimes {
  readonly at: number;
  readonly cores: number;
}

/** A start let in at `at`, epoch ms. */
export interface ListedStart extends CpuStart {
  readonly at: number;
}

/**
 * How busy the host was: `busyPct` shows the load of the starts let in before `showsBefore`, epoch ms, and of no later
 * one. `unmeasured` when nothing could tell, which holds no start.
 */
export type CpuReading = { readonly kind: 'measured'; readonly busyPct: number; readonly showsBefore: number } | { readonly kind: 'unmeasured' };

/**
 * Whether a start may go: `room`, or the host too full for it, by what was measured (`busyPct`) and by the cores of the
 * starts let in since (`startingCores`), which the reading does not show yet.
 */
export type CeilingAnswer = { readonly kind: 'room' } | { readonly kind: 'full'; readonly busyPct: number; readonly startingCores: number; readonly maxPct: number };

/** A {@link CeilingAnswer} that holds the start. */
export type CeilingFull = Extract<CeilingAnswer, { readonly kind: 'full' }>;

/** What a {@link CeilingFull} says, as a wait, a refusal or a warning names it. */
export function ceilingFullText({ busyPct, startingCores, maxPct }: CeilingFull): string {
  const starting = startingCores === 0 ? '' : `, and ${startingCores} of its cores counted for what just started`;
  return `host CPU ${busyPct}% busy${starting}; nothing new starts over ${maxPct}% (host.cpuMaxPct)`;
}

/**
 * The ceiling as who is about to start something asks it: a reading, then its admission under the admit file. Who waits
 * judges the reading it has beside {@link starts}, so a wait claims no file.
 */
export interface StartCeiling {
  /** Turned off (`host.cpuMaxPct` 100): it holds nothing, so nothing need ask it. */
  readonly off: boolean;
  /** `gap` is the wait of a caller that reads the host over `CPU_READ_GAP_MS` itself, so the two reads share it. */
  measure(gap?: Promise<unknown>): Promise<CpuReading>;
  /** The starts let in lately, as {@link judge} counts them; none with the ceiling off, which reads no file. */
  starts(): Promise<readonly ListedStart[]>;
  /** Whether `start` has room by `reading` beside `starts`. It lists nothing, so only {@link admit} lets a start go. */
  judge(reading: CpuReading, start: CpuStart, starts: readonly ListedStart[]): CeilingAnswer;
  admit(reading: CpuReading, start: CpuStart): Promise<CeilingAnswer>;
  /** The most processes a step may run at once without filling the host past the ceiling by itself; 1 at least. */
  maxWorkers(): number;
  /** {@link maxWorkers} where it keeps a step from taking every core; undefined where it limits nothing (one core, or the ceiling off). */
  workerCap(): number | undefined;
}

/** The reading of who could measure nothing, which holds no start. */
export const UNMEASURED: CpuReading = { kind: 'unmeasured' };
const ROOM: CeilingAnswer = { kind: 'room' };

export interface CpuCeilingPorts {
  readonly cpu: HostCpu;
  readonly files: Files;
  readonly clock: Clock;
  readonly sleep: Sleep;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isSample(value: unknown): value is CpuSample {
  return isRecord(value) && isCount(value['at']) && isCount(value['cores']) && isCount(value['idleMs']) && isCount(value['totalMs']);
}

function isListedStart(value: unknown): value is ListedStart {
  return isRecord(value) && isCount(value['at']) && isCount(value['cores']) && typeof value['heavy'] === 'boolean';
}

/** The sound entries of a file's list `name`; none for a file of another format or one that is no JSON. */
function entriesOf<T>(text: string | undefined, name: string, isEntry: (value: unknown) => value is T): readonly T[] {
  const file = text === undefined ? undefined : parseObject(text);
  const entries: unknown = file?.[VERSION_FIELD] === FORMAT ? file[name] : undefined;
  return Array.isArray(entries) ? entries.filter(isEntry) : [];
}

/**
 * The host's CPU ceiling (T8427): whether one more start fits under `maxPct` percent of the host's CPU time, whatever
 * is to start. Every process on the host shares two files beside the host lock: `<lock>.cpu-samples`, the counters read
 * lately, and `<lock>.cpu-starts`, the starts let in lately.
 *
 * The counters only grow and are the same for every process, so one read compared with a stored sample gives the true
 * average between the two, with no wait. {@link measure} reads the CPU and is called only by who has something to
 * start; {@link admit} then decides, under the admit file, and reads none. Who only asks, and starts nothing by the
 * answer, takes {@link look}.
 *
 * Neither file is trusted: a sample that cannot be of this host since it started is left out, and a file that cannot be
 * read or written holds nothing back. `maxPct` 100 turns the ceiling off: nothing is read or written.
 */
export class CpuCeiling implements StartCeiling {
  private readonly samplesPath: string;
  private readonly startsPath: string;
  private readonly maxPct: number;
  private readonly ports: CpuCeilingPorts;

  constructor(lockPath: string, maxPct: number, ports: CpuCeilingPorts) {
    this.samplesPath = `${lockPath}.cpu-samples`;
    this.startsPath = `${lockPath}.cpu-starts`;
    this.maxPct = maxPct;
    this.ports = ports;
  }

  /**
   * The reading for a start that can wait: with no sample to compare with, the CPU is read twice, `CPU_READ_GAP_MS` apart,
   * or at the two ends of the caller's own `gap`.
   */
  async measure(gap?: Promise<unknown>): Promise<CpuReading> {
    if (this.off) {
      return UNMEASURED;
    }
    const first = this.read();
    const base = await this.baseFor(first);
    if (base !== undefined) {
      return readingBetween(base, first);
    }
    await (gap ?? this.ports.sleep(CPU_READ_GAP_MS));
    return readingBetween(first, this.read());
  }

  /**
   * The reading for a hook, which never sleeps: its time limit is shared with the guards, and a hook that runs out of
   * time refuses nothing. `unmeasured` with no sample to compare with; the one it leaves serves the next look.
   */
  async glance(): Promise<CpuReading> {
    if (this.off) {
      return UNMEASURED;
    }
    const now = this.read();
    const base = await this.baseFor(now);
    return base === undefined ? UNMEASURED : readingBetween(base, now);
  }

  /** {@link admit}'s answer with nothing listed: for who asks ahead of a start, or may not wait for the admit file. */
  async look(reading: CpuReading, start: CpuStart): Promise<CeilingAnswer> {
    return this.judge(reading, start, await this.starts());
  }

  /** Lists a start that goes whatever the room, so those after it count it. The caller holds the admit file. */
  async note(start: CpuStart): Promise<void> {
    if (!this.off) {
      await this.list(start, await this.starts());
    }
  }

  /**
   * Whether `start` may go by `reading`, listing it when so. The caller holds the host's admit file, so no two starts
   * are judged on the same room.
   *
   * With no start let in that the reading does not show, the measure alone decides. Each further start adds the cores of
   * all those it does not show, its own too, so an idle host takes several at once and a nearly full one takes one,
   * until a later reading shows its real load.
   */
  async admit(reading: CpuReading, start: CpuStart): Promise<CeilingAnswer> {
    if (this.off) {
      return ROOM;
    }
    const listed = await this.starts();
    const answer = this.judge(reading, start, listed);
    if (answer.kind === 'room') {
      await this.list(start, listed);
    }
    return answer;
  }

  get off(): boolean {
    return this.maxPct >= 100;
  }

  maxWorkers(): number {
    return Math.max(1, Math.floor((this.ports.cpu.cores() * this.maxPct) / 100));
  }

  workerCap(): number | undefined {
    const most = this.maxWorkers();
    return most < this.ports.cpu.cores() ? most : undefined;
  }

  judge(reading: CpuReading, start: CpuStart, starts: readonly ListedStart[]): CeilingAnswer {
    if (this.off || reading.kind !== 'measured') {
      return ROOM;
    }
    const unseen = starts.filter((one) => one.at >= reading.showsBefore);
    const startingCores = unseen.reduce((sum, one) => sum + one.cores, 0);
    const startingPct = unseen.length === 0 ? 0 : ((startingCores + start.cores) * 100) / this.ports.cpu.cores();
    const secondHeavy = start.heavy && unseen.some((one) => one.heavy);
    return secondHeavy || reading.busyPct + startingPct > this.maxPct ? { kind: 'full', busyPct: reading.busyPct, startingCores, maxPct: this.maxPct } : ROOM;
  }

  async starts(): Promise<readonly ListedStart[]> {
    if (this.off) {
      return [];
    }
    const now = this.ports.clock.now();
    return entriesOf(await this.load(this.startsPath), 'starts', isListedStart).filter((one) => one.at <= now && now - one.at <= START_KEPT_MS);
  }

  private async list({ cores, heavy }: CpuStart, listed: readonly ListedStart[]): Promise<void> {
    await this.save(this.startsPath, { starts: [...listed, { at: this.ports.clock.now(), cores, heavy }] });
  }

  private read(): CpuSample {
    const { cpu, clock } = this.ports;
    const { idleMs, totalMs } = cpu.times();
    return { at: clock.now(), cores: cpu.cores(), idleMs, totalMs };
  }

  /** The youngest stored sample at least `MIN_WINDOW_MS` older than `now`; stores `now` when the newest is that old. */
  private async baseFor(now: CpuSample): Promise<CpuSample | undefined> {
    const stored = entriesOf(await this.load(this.samplesPath), 'samples', isSample)
      .filter((sample) => isComparable(sample, now))
      .toSorted((a, b) => a.at - b.at);
    const newest = stored.at(-1);
    if (newest === undefined || now.at - newest.at >= MIN_WINDOW_MS) {
      await this.save(this.samplesPath, { samples: [...stored, now] });
    }
    return stored.findLast((sample) => now.at - sample.at >= MIN_WINDOW_MS);
  }

  private load(path: string): Promise<string | undefined> {
    return this.ports.files.read(path).catch(() => undefined);
  }

  private async save(path: string, lists: Readonly<Record<string, readonly unknown[]>>): Promise<void> {
    await this.ports.files.write(path, JSON.stringify({ [VERSION_FIELD]: FORMAT, ...lists })).catch(() => undefined);
  }
}

/**
 * Whether `sample` can be compared with `now`: of the last `MAX_WINDOW_MS`, with no counter above the live one (a host
 * started again since counts from 0) and over as many cores. So an old, planted or damaged sample misleads one window
 * at most.
 */
function isComparable(sample: CpuSample, now: CpuSample): boolean {
  const ageMs = now.at - sample.at;
  return ageMs >= 0 && ageMs <= MAX_WINDOW_MS && sample.idleMs <= now.idleMs && sample.totalMs <= now.totalMs && sample.cores === now.cores;
}

/** The load between two reads. Two close together show no start of the last `MIN_WINDOW_MS`: its program may still be loading. */
function readingBetween(before: CpuSample, after: CpuSample): CpuReading {
  const idlePct = idlePctBetween(before, after);
  return idlePct === undefined ? UNMEASURED : { kind: 'measured', busyPct: 100 - idlePct, showsBefore: Math.min(before.at, after.at - MIN_WINDOW_MS) };
}
