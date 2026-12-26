import { join } from 'node:path';
import type { Files } from './files.ts';
import { stringField, type JsonRecord } from './guards.ts';
import { appendJsonlLines, parseObject } from './jsonl.ts';
import type { Clock, Mutex } from './lock.ts';
import type { LogFile } from './log-file.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long an aged log keeps a record in place, and how much longer its oldest may stay there before a write
 * archives: the slack makes the rewrite run about once a day, not at every write.
 */
export interface AgePolicy {
  readonly keepDays: number;
  readonly slackDays: number;
}

/**
 * The hooks' aged logs (cli/aged-logs.ts). A dedup record (inbox-shown, bind-hints) older than a week belongs to a
 * Claude Code session that has almost always ended; one still running past it is shown an unread line or a hint once
 * more. The prompt answers feed a daily triage, which a week of them covers.
 */
export const HOOK_LOG_AGE: AgePolicy = { keepDays: 7, slackDays: 1 };

/**
 * The key a dedup log's readers take a record's newest by (inbox/shown.ts: one per inbox and Claude Code session);
 * undefined for a record that is no key's, which is never superseded.
 */
export type RecordKey = (record: JsonRecord) => string | undefined;

/**
 * Tells, from every record of a log in file order, which of them stay in place whatever their age: those a reader
 * still acts on, such as an ask nobody answered yet. A record it lets go moves by its age as any other.
 */
export type RecordStays = (records: readonly JsonRecord[]) => (record: JsonRecord) => boolean;

/**
 * The state logs a person or a proof reads back (wakes, idle-pass, cli/aged-logs.ts). Two weeks cover the 7-day
 * average of a wake's cost and a week of proofs twice over; older records stay readable in the archive.
 */
export const STATE_LOG_AGE: AgePolicy = { keepDays: 14, slackDays: 1 };

export interface AgeSplit {
  /**
   * The lines to archive, as written and in file order: the leading records dated before the cutoff and undated lines
   * among them, less those that stay, then, given a key, every later record a newer one of its key supersedes.
   */
  readonly moved: string;
  readonly movedLines: number;
  /** Of `movedLines`, those moved as superseded, whatever their age. */
  readonly supersededLines: number;
  /** The rest as written: the old records that stay, then all from the first record dated at or after the cutoff. */
  readonly kept: string;
  readonly keptLines: number;
}

/** A line's `at` in epoch milliseconds; undefined for a line that is not a record with a readable `at`. */
function dateOf(line: string): number | undefined {
  const record = parseObject(line.trim());
  const at = record === undefined ? undefined : stringField(record, 'at');
  const ms = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isNaN(ms) ? undefined : ms;
}

function countLines(lines: readonly string[]): number {
  return lines.filter((line) => line.trim() !== '').length;
}

/** The indexes of `lines` holding a record of a key that a later line holds again. */
function supersededIn(lines: readonly string[], keyOf: RecordKey): ReadonlySet<number> {
  const seen = new Set<string>();
  const superseded = new Set<number>();
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const record = parseObject((lines[index] ?? '').trim());
    const key = record === undefined ? undefined : keyOf(record);
    if (key !== undefined && seen.has(key)) {
      superseded.add(index);
    } else if (key !== undefined) {
      seen.add(key);
    }
  }
  return superseded;
}

/** The lines of `lines` that `stays` keeps, told from every record of the log; a damaged line never stays. */
function stayingIn(lines: readonly string[], stays: RecordStays): ReadonlySet<number> {
  const parsed = lines.map((line) => parseObject(line.trim()));
  const staysHere = stays(parsed.filter((record) => record !== undefined));
  return new Set(parsed.flatMap((record, index) => (record !== undefined && staysHere(record) ? [index] : [])));
}

/**
 * Splits a log at its first record dated at or after `cutoffMs`. Only that leading run moves by age, never an old
 * record written after a newer one: readers take a key's newest record by file order (inbox/shown.ts,
 * hooks/hint-log.ts), so every key that keeps a record keeps the same newest one. Given `keyOf`, a record a later one
 * of its key supersedes moves too, at any age: no reader takes it again, and the prompt hook writes one per prompt
 * that shows lines, so a busy team's week of them is mostly superseded. Given `stays`, an old record it names is kept,
 * ahead of the rest.
 */
export function splitByAge(text: string, cutoffMs: number, keyOf?: RecordKey, stays?: RecordStays): AgeSplit {
  const lines = text.split(/(?<=\n)/);
  const first = lines.findIndex((line) => (dateOf(line) ?? Number.NEGATIVE_INFINITY) >= cutoffMs);
  const end = first === -1 ? lines.length : first;
  const staying = stays === undefined ? new Set<number>() : stayingIn(lines, stays);
  const aged = lines.slice(0, end).filter((_, index) => !staying.has(index));
  const stayed = lines.slice(0, end).filter((_, index) => staying.has(index));
  const rest = lines.slice(end);
  const superseded = keyOf === undefined ? new Set<number>() : supersededIn(rest, keyOf);
  const gone = rest.filter((_, index) => superseded.has(index));
  const kept = [...stayed, ...rest.filter((_, index) => !superseded.has(index))];
  return {
    moved: [...aged, ...gone].join(''),
    movedLines: countLines(aged) + gone.length,
    supersededLines: gone.length,
    kept: kept.join(''),
    keptLines: countLines(kept),
  };
}

/** Where an aged log lives, and where its old records go. */
export interface AgedLogPaths {
  readonly live: string;
  /** The state archive: moved records are appended to `<archive>/<name>-YYYYMMDD.jsonl` (the run's UTC day), never deleted. */
  readonly archive: string;
  readonly name: string;
}

export interface AgedLogDeps {
  readonly files: Files;
  /** Taken by every append and every archive run, so no append lands between an archive's read and its rewrite. */
  readonly mutex: Mutex;
  readonly clock: Clock;
}

/** What an archive run moves, keeps and writes to. */
export interface AgeArchivePlan {
  readonly name: string;
  /** Records dated before this move, and with a key, every record a newer one of its key supersedes. */
  readonly cutoff: Date;
  readonly split: AgeSplit;
  readonly archiveFile: string;
}

/**
 * A log whose writes keep it short: an append that finds its oldest record over `keepDays` + `slackDays` old moves
 * every record older than `keepDays` to the state archive, in the same lock (T336); given `keyOf`, that run also moves
 * every record a newer one of its key supersedes, and given `stays`, it leaves each record that one names in place.
 */
export class AgedLogFile implements LogFile {
  private readonly deps: AgedLogDeps;
  private readonly paths: AgedLogPaths;
  private readonly policy: AgePolicy;
  private readonly keyOf: RecordKey | undefined;
  private readonly stays: RecordStays | undefined;

  constructor(deps: AgedLogDeps, paths: AgedLogPaths, policy: AgePolicy = HOOK_LOG_AGE, keyOf?: RecordKey, stays?: RecordStays) {
    this.deps = deps;
    this.paths = paths;
    this.policy = policy;
    this.keyOf = keyOf;
    this.stays = stays;
  }

  /** The file the log's writes append to, which an archive run rewrites. */
  get livePath(): string {
    return this.paths.live;
  }

  read(): Promise<string | undefined> {
    return this.deps.files.read(this.paths.live);
  }

  /**
   * Appends under the log's lock, on a line of its own after one a stopped writer left torn, then archives when due. A
   * failed archive leaves the append saved; the next write retries it.
   */
  async append(text: string): Promise<void> {
    await this.deps.mutex.run(async () => {
      await appendJsonlLines(this.deps.files, this.paths.live, text);
      // The append is the caller's; the archive is upkeep that the next write runs again.
      await this.archiveIfDue().catch(() => undefined);
    });
  }

  /** What archiving now would move and keep; it reads only and takes no lock. */
  plan(): Promise<AgeArchivePlan> {
    return this.planBefore(this.cutoffMs(this.policy.keepDays));
  }

  /**
   * Moves every record older than `keepDays`, and every superseded one, to the archive under the log's lock, due or
   * not, and returns what it moved.
   */
  archive(): Promise<AgeArchivePlan> {
    return this.deps.mutex.run(() => this.archiveBefore(this.cutoffMs(this.policy.keepDays)));
  }

  private async archiveIfDue(): Promise<void> {
    const text = (await this.deps.files.read(this.paths.live)) ?? '';
    const due = splitByAge(text, this.cutoffMs(this.policy.keepDays + this.policy.slackDays), undefined, this.stays);
    if (due.moved !== '') {
      await this.archiveBefore(this.cutoffMs(this.policy.keepDays));
    }
  }

  private async archiveBefore(cutoffMs: number): Promise<AgeArchivePlan> {
    const plan = await this.planBefore(cutoffMs);
    if (plan.split.moved !== '') {
      // The archive is written first: a rewrite that then fails leaves the records in both files, never in neither.
      await this.deps.files.append(plan.archiveFile, plan.split.moved);
      await this.deps.files.write(this.paths.live, plan.split.kept);
    }
    return plan;
  }

  private async planBefore(cutoffMs: number): Promise<AgeArchivePlan> {
    const text = (await this.deps.files.read(this.paths.live)) ?? '';
    const day = new Date(this.deps.clock.now()).toISOString().slice(0, 10).replaceAll('-', '');
    return {
      name: this.paths.name,
      cutoff: new Date(cutoffMs),
      split: splitByAge(text, cutoffMs, this.keyOf, this.stays),
      archiveFile: join(this.paths.archive, `${this.paths.name}-${day}.jsonl`),
    };
  }

  private cutoffMs(days: number): number {
    return this.deps.clock.now() - days * DAY_MS;
  }
}
