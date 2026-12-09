import { join } from 'node:path';
import type { Files } from './files.ts';
import { stringField, type JsonRecord } from './guards.ts';
import { parseObject } from './jsonl.ts';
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
 * How long a superseded record stays after the one that superseded it: a reader may ask which record of a key stood at
 * a past time. The wake check does, for a dropped wake's ask, once its hold of up to 30 minutes and the turn it then
 * meets are over (wake/asks.ts, `shownByOf` in inbox/inbox.ts); a day is longer than both.
 */
export const SUPERSEDED_KEEP_MS = DAY_MS;

/** Which records a newer one supersedes for good: those of a key `keyOf` gives with a later record dated before `beforeMs`. */
export interface Superseding {
  readonly keyOf: RecordKey;
  readonly beforeMs: number;
}

/**
 * The state logs a person or a proof reads back (wakes, idle-pass, cli/aged-logs.ts). Two weeks cover the 7-day
 * average of a wake's cost and a week of proofs twice over; older records stay readable in the archive.
 */
export const STATE_LOG_AGE: AgePolicy = { keepDays: 14, slackDays: 1 };

export interface AgeSplit {
  /**
   * The lines to archive, as written and in file order: the leading records dated before the cutoff and undated lines
   * among them, then, given a key, every later record that one of its key dated before the limit supersedes.
   */
  readonly moved: string;
  readonly movedLines: number;
  /** Of `movedLines`, those moved as superseded, whatever their own age. */
  readonly supersededLines: number;
  /** The rest as written, from the first record dated at or after the cutoff. */
  readonly kept: string;
  readonly keptLines: number;
}

/** A line's `at` in epoch milliseconds; undefined for a line that is not a record with a readable `at`. */
function dateOf(line: string): number | undefined {
  const record = parseObject(line.trim());
  return record === undefined ? undefined : recordDateOf(record);
}

/** A record's `at` in epoch milliseconds; undefined when it has no readable one. */
function recordDateOf(record: JsonRecord): number | undefined {
  const at = stringField(record, 'at');
  const ms = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isNaN(ms) ? undefined : ms;
}

function countLines(lines: readonly string[]): number {
  return lines.filter((line) => line.trim() !== '').length;
}

/** The indexes of `lines` holding a record of a key that a later line, dated before the limit, holds again. */
function supersededIn(lines: readonly string[], { keyOf, beforeMs }: Superseding): ReadonlySet<number> {
  const settled = new Set<string>();
  const superseded = new Set<number>();
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? '';
    const record = parseObject(line.trim());
    const key = record === undefined ? undefined : keyOf(record);
    if (key === undefined) {
      continue;
    }
    if (settled.has(key)) {
      superseded.add(index);
    } else if ((dateOf(line) ?? Number.POSITIVE_INFINITY) < beforeMs) {
      settled.add(key);
    }
  }
  return superseded;
}

/**
 * Splits a log at its first record dated at or after `cutoffMs`. Only that leading run moves by age, never an old
 * record written after a newer one: readers take a key's newest record by file order (inbox/shown.ts,
 * hooks/hint-log.ts), so every key that keeps a record keeps the same newest one. Given `superseding`, a record that a
 * later one of its key, dated before the limit, supersedes moves too, whatever its own age: the prompt hook writes one
 * per prompt that shows lines, so a busy team's week of them is mostly superseded. A record superseded only since the
 * limit stays, for a reader that asks what stood before then ({@link SUPERSEDED_KEEP_MS}).
 */
export function splitByAge(text: string, cutoffMs: number, superseding?: Superseding): AgeSplit {
  const lines = text.split(/(?<=\n)/);
  const first = lines.findIndex((line) => (dateOf(line) ?? Number.NEGATIVE_INFINITY) >= cutoffMs);
  const end = first === -1 ? lines.length : first;
  const aged = lines.slice(0, end);
  const rest = lines.slice(end);
  const superseded = superseding === undefined ? new Set<number>() : supersededIn(rest, superseding);
  const gone = rest.filter((_, index) => superseded.has(index));
  const kept = rest.filter((_, index) => !superseded.has(index));
  return {
    moved: [...aged, ...gone].join(''),
    movedLines: countLines(aged) + gone.length,
    supersededLines: gone.length,
    kept: kept.join(''),
    keptLines: countLines(kept),
  };
}

/**
 * How an aged log picks what an archive run moves: `split` at the run's cutoff (keep days back) and its time, and
 * `due`, whether a write that finds the log as it is archives now, at the cutoff keep days plus slack back.
 */
export interface AgeRule {
  split(text: string, cutoffMs: number, nowMs: number): AgeSplit;
  due(text: string, cutoffMs: number): boolean;
  /** The records an archive run moves, for a person: `check` LOG-SIZE's remedy (cli/log-size-check.ts). */
  moves(keepDays: number): string;
}

/**
 * The leading records dated before the cutoff move (splitByAge); given `keyOf`, so does every later record that one of
 * its key, itself over a day old (SUPERSEDED_KEEP_MS), supersedes. Only age makes a write due: superseded records alone
 * wait for the next aged run.
 */
export function byAge(keyOf?: RecordKey): AgeRule {
  return {
    split: (text, cutoffMs, nowMs) =>
      splitByAge(text, cutoffMs, keyOf === undefined ? undefined : { keyOf, beforeMs: nowMs - SUPERSEDED_KEEP_MS }),
    due: (text, cutoffMs) => splitByAge(text, cutoffMs).moved !== '',
    moves: (keepDays) => `its records older than ${keepDays} days`,
  };
}

/** Records by age alone, no key: the rule of every aged log but inbox-shown's and inbox-marks'. */
export const BY_AGE: AgeRule = byAge();

/**
 * Splits off each record dated before `cutoffMs` that a later record of its key, also dated before it, supersedes:
 * every key keeps its newest record from before the cutoff and all its records after. A reader that takes a key's
 * newest record as of any time since the cutoff (inbox/inbox.ts readSinceOf: the newest mark at or before a handover)
 * finds the one it found before. Undated and keyless lines stay, at any age.
 */
export function splitSupersededBefore(text: string, cutoffMs: number, keyOf: RecordKey): AgeSplit {
  const lines = text.split(/(?<=\n)/);
  const newestBefore = new Map<string, number>();
  const oldKeys = lines.map((line, index) => {
    const record = parseObject(line.trim());
    const ms = record === undefined ? undefined : recordDateOf(record);
    const key = record === undefined || ms === undefined || ms >= cutoffMs ? undefined : keyOf(record);
    if (key !== undefined) {
      newestBefore.set(key, index);
    }
    return key;
  });
  const moves = (index: number): boolean => {
    const key = oldKeys[index];
    return key !== undefined && newestBefore.get(key) !== index;
  };
  const moved = lines.filter((_, index) => moves(index));
  const kept = lines.filter((_, index) => !moves(index));
  return { moved: moved.join(''), movedLines: moved.length, supersededLines: moved.length, kept: kept.join(''), keptLines: countLines(kept) };
}

/**
 * Only superseded old records move (splitSupersededBefore), never a key's last one: for a log whose every key's newest
 * record is read at any age, such as the inbox read marks. Due once a record past the slack has a newer old one.
 */
export function supersededBefore(keyOf: RecordKey, keyName: string): AgeRule {
  const split = (text: string, cutoffMs: number): AgeSplit => splitSupersededBefore(text, cutoffMs, keyOf);
  return {
    split,
    due: (text, cutoffMs) => split(text, cutoffMs).moved !== '',
    moves: (keepDays) => `its records older than ${keepDays} days that a newer one of their ${keyName} supersedes`,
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
  /** The keep days' cutoff the run's rule split at. */
  readonly cutoff: Date;
  readonly split: AgeSplit;
  readonly archiveFile: string;
}

/**
 * A log whose writes keep it short: an append that its rule finds due at `keepDays` + `slackDays` moves what the rule
 * splits off at `keepDays` to the state archive, in the same lock (T336). The default rule, BY_AGE, moves every record
 * older than `keepDays`, due once the oldest is past the slack too.
 */
export class AgedLogFile implements LogFile {
  private readonly deps: AgedLogDeps;
  private readonly paths: AgedLogPaths;
  private readonly policy: AgePolicy;
  private readonly rule: AgeRule;

  constructor(deps: AgedLogDeps, paths: AgedLogPaths, policy: AgePolicy = HOOK_LOG_AGE, rule: AgeRule = BY_AGE) {
    this.deps = deps;
    this.paths = paths;
    this.policy = policy;
    this.rule = rule;
  }

  /** The file the log's writes append to, which an archive run rewrites. */
  get livePath(): string {
    return this.paths.live;
  }

  read(): Promise<string | undefined> {
    return this.deps.files.read(this.paths.live);
  }

  /** Appends under the log's lock, then archives when due. A failed archive leaves the append saved; the next write retries it. */
  async append(text: string): Promise<void> {
    await this.deps.mutex.run(async () => {
      await this.deps.files.append(this.paths.live, text);
      // The append is the caller's; the archive is upkeep that the next write runs again.
      await this.archiveIfDue().catch(() => undefined);
    });
  }

  /** What archiving now would move and keep; it reads only and takes no lock. */
  plan(): Promise<AgeArchivePlan> {
    return this.planBefore(this.cutoffMs(this.policy.keepDays));
  }

  /**
   * Moves what the rule splits off at `keepDays` to the archive under the log's lock, due or not, and returns what it
   * moved.
   */
  archive(): Promise<AgeArchivePlan> {
    return this.deps.mutex.run(() => this.archiveBefore(this.cutoffMs(this.policy.keepDays)));
  }

  private async archiveIfDue(): Promise<void> {
    const text = (await this.deps.files.read(this.paths.live)) ?? '';
    if (this.rule.due(text, this.cutoffMs(this.policy.keepDays + this.policy.slackDays))) {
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
    const now = this.deps.clock.now();
    const day = new Date(now).toISOString().slice(0, 10).replaceAll('-', '');
    return {
      name: this.paths.name,
      cutoff: new Date(cutoffMs),
      split: this.rule.split(text, cutoffMs, now),
      archiveFile: join(this.paths.archive, `${this.paths.name}-${day}.jsonl`),
    };
  }

  private cutoffMs(days: number): number {
    return this.deps.clock.now() - days * DAY_MS;
  }
}
