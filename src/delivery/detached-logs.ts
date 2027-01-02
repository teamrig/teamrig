import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import { claimsDirOf } from './claims.ts';
import { runRecordPathOf } from './detached-runs.ts';
import { DETACHED_RUN_ID } from './ledger.ts';
import { parkedDirOf, parkedPathOf } from './parked.ts';

const DAY_MS = 24 * 60 * 60 * 1_000;

/** A run's log written to within this stays, however much the logs hold together: a session may still be reading it. */
export const RUN_LOG_MIN_KEEP_MS = DAY_MS;

/** A run's log last written longer ago than this goes. */
export const RUN_LOG_MAX_KEEP_MS = 14 * DAY_MS;

/** Past this many bytes in all, the oldest runs' logs go first, down to it. */
export const RUN_LOGS_MAX_BYTES = 192 * 1024 * 1024;

const LOG_SUFFIX = '.log';

/** What one trim of a detached folder did. */
export interface LogTrim {
  readonly removed: number;
  /** The bytes of the logs removed. */
  readonly bytes: number;
  /** Why the first log that could not be removed was not; the next trim tries it again. */
  readonly failure?: string;
}

/** Some of a detached folder's run logs, summed up. */
export interface LogGroup {
  readonly count: number;
  readonly bytes: number;
  /** When the oldest of them was last written, in ms; none for an empty group. */
  readonly oldestAt?: number;
}

/** What a trim of a detached folder would do now. */
export interface LogTrimPreview {
  readonly trimmed: LogGroup;
  readonly kept: LogGroup;
  /** Why the first log that could not be looked at was not; it counts as kept. */
  readonly failure?: string;
}

interface RunLog {
  readonly id: string;
  readonly path: string;
  readonly bytes: number;
  readonly writtenAt: number;
}

/** All a look at the logs needs: nothing in it can change a file. */
type LookFiles = Pick<Files, 'list' | 'size' | 'modifiedAt'>;

type TrimFiles = LookFiles & Pick<Files, 'remove'>;

function bytesOf(logs: readonly RunLog[]): number {
  return logs.reduce((sum, { bytes }) => sum + bytes, 0);
}

/** `logs`, oldest first, summed up. */
function groupOf(logs: readonly RunLog[]): LogGroup {
  const oldest = logs[0];
  return { count: logs.length, bytes: bytesOf(logs), ...(oldest === undefined ? {} : { oldestAt: oldest.writtenAt }) };
}

/** The logs of detached runs in `dir`, oldest first: only names a run's id makes, so no other file is ever one. */
async function runLogsIn(files: LookFiles, dir: string): Promise<readonly RunLog[]> {
  const logs: RunLog[] = [];
  for (const name of await files.list(dir)) {
    const id = name.endsWith(LOG_SUFFIX) ? name.slice(0, -LOG_SUFFIX.length) : '';
    if (!DETACHED_RUN_ID.test(id)) {
      continue;
    }
    const path = join(dir, name);
    const [bytes, writtenAt] = [await files.size(path), await files.modifiedAt(path)];
    if (bytes !== undefined && writtenAt !== undefined) {
      logs.push({ id, path, bytes, writtenAt });
    }
  }
  return logs.sort((a, b) => a.writtenAt - b.writtenAt);
}

/**
 * Whether the run `id` may still write its log: it is parked, claimed by a dispatcher, or has a run record. They are
 * looked for in the order a step moves through them, each written before the one before it goes, so a step taken
 * between two looks is still seen. A file there counts even when it cannot be read as what its name says.
 */
async function mayStillRun(files: LookFiles, dir: string, id: string): Promise<boolean> {
  if ((await files.size(parkedPathOf(parkedDirOf(dir), id))) !== undefined) {
    return true;
  }
  if ((await files.list(claimsDirOf(dir))).some((name) => name.startsWith(`${id}.`))) {
    return true;
  }
  return (await files.size(runRecordPathOf(dir, id))) !== undefined;
}

/** The logs one pass over a detached folder took and those it left, each oldest first. */
interface Sweep {
  readonly taken: readonly RunLog[];
  readonly kept: readonly RunLog[];
  readonly failure?: string;
}

/**
 * Gives `take` the logs of ended detached runs in the detached folder `dir` that are past keeping: those last written
 * over {@link RUN_LOG_MAX_KEEP_MS} ago, then the oldest while all together hold more than {@link RUN_LOGS_MAX_BYTES}.
 * The log of a run that may still write it stays however old, and so does any log younger than
 * {@link RUN_LOG_MIN_KEEP_MS}. A log `take` fails on is kept, and the rest are still looked at.
 */
async function sweepRunLogs(files: LookFiles, dir: string, now: number, take: (log: RunLog) => Promise<void>): Promise<Sweep> {
  const logs = await runLogsIn(files, dir);
  let held = bytesOf(logs);
  const taken = new Set<RunLog>();
  let failure: string | undefined;
  for (const log of logs) {
    const age = now - log.writtenAt;
    // Oldest first: once one log is kept for its age, every later one is too.
    if (age < RUN_LOG_MIN_KEEP_MS || (age <= RUN_LOG_MAX_KEEP_MS && held <= RUN_LOGS_MAX_BYTES)) {
      break;
    }
    try {
      if (await mayStillRun(files, dir, log.id)) {
        continue;
      }
      await take(log);
      held -= log.bytes;
      taken.add(log);
    } catch (error) {
      failure ??= `${log.path}: ${errorMessage(error)}`;
    }
  }
  return { taken: [...taken], kept: logs.filter((log) => !taken.has(log)), ...(failure === undefined ? {} : { failure }) };
}

/** Removes the logs of ended detached runs in `dir` that are past keeping; one that cannot be removed is left. */
export async function trimRunLogs(files: TrimFiles, dir: string, now: number): Promise<LogTrim> {
  const { taken, failure } = await sweepRunLogs(files, dir, now, async ({ path }) => {
    await files.remove(path);
  });
  return { removed: taken.length, bytes: bytesOf(taken), ...(failure === undefined ? {} : { failure }) };
}

/** What {@link trimRunLogs} would do in `dir` at `now`, by the same choice of logs. It only looks: `files` cannot remove. */
export async function previewRunLogs(files: LookFiles, dir: string, now: number): Promise<LogTrimPreview> {
  const { taken, kept, failure } = await sweepRunLogs(files, dir, now, async () => undefined);
  return { trimmed: groupOf(taken), kept: groupOf(kept), ...(failure === undefined ? {} : { failure }) };
}
