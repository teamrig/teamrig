import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isRecord, stringField } from '../core/guards.ts';

/** The folder of detached runs' end records, inside the detached folder (`detachedDirOf`). */
export const RUN_ENDS_DIR = 'ended';

/** The suffix of a run's end record. */
export const RUN_END_SUFFIX = '.end.json';

/** The end record's format; a field added is a new format (CONTRIBUTING, Stored files). */
export const RUN_END_FORMAT = 1;

/** The format of a quiet run's end (`queue --detach --quiet`): format 1 and `quiet`. Only such a run is written in it. */
export const RUN_END_QUIET_FORMAT = 2;

/** How long an end record is kept: a step queued after a run (`queue --after-run`) is queued the same day. */
export const RUN_END_KEEP_MS = 24 * 60 * 60 * 1_000;

/**
 * How a detached run ended (T7656), written by the run as it ends, before its run record goes: a step queued after it
 * (`queue --after-run`) waits until this is there, and runs only when its last line is a pass. A quiet run that died
 * with none gets one from the sweep that tells its death ({@link DIED_LAST}); a loud one that died has none.
 */
export interface RunEnd {
  readonly v: typeof RUN_END_FORMAT | typeof RUN_END_QUIET_FORMAT;
  readonly id: string;
  readonly session: string;
  /** The run's last line: `DONE exit 0`, `FAILED ...`, `REFUSED ...`, `NOT RUN ...`, or {@link DIED_LAST}. */
  readonly last: string;
  /** An ISO time: when it ended. */
  readonly endedAt: string;
  /** Format 2 only: its end woke no one, so a loud step queued after it and not run wakes the session itself. */
  readonly quiet?: true;
}

/** The last line of a run that passed: what lets a step queued after it run. */
export const PASSED_LAST = 'DONE';

/** What a sweep keeps as the last line of a quiet run that died before it wrote one. */
export const DIED_LAST = 'DIED with no end of its own';

/** Whether the run that ended with `end`'s last line passed, so a step queued after it runs. */
export function passed(end: Pick<RunEnd, 'last'>): boolean {
  return end.last.startsWith(PASSED_LAST);
}

/** The end records' folder of the detached folder `detachedDir`. */
export function runEndsDirOf(detachedDir: string): string {
  return join(detachedDir, RUN_ENDS_DIR);
}

/** The end record of run `id` in the detached folder `detachedDir`. */
export function runEndPathOf(detachedDir: string, id: string): string {
  return join(runEndsDirOf(detachedDir), `${id}${RUN_END_SUFFIX}`);
}

export function formatRunEnd(end: RunEnd): string {
  return `${JSON.stringify(end)}\n`;
}

/** The end record in `text`, or undefined when it is not one. */
export function parseRunEnd(text: string): RunEnd | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || (value['v'] !== RUN_END_FORMAT && value['v'] !== RUN_END_QUIET_FORMAT)) {
    return undefined;
  }
  const quiet = value['v'] === RUN_END_QUIET_FORMAT;
  if (quiet && value['quiet'] !== true) {
    return undefined;
  }
  const [id, session, last, endedAt] = [stringField(value, 'id'), stringField(value, 'session'), stringField(value, 'last'), stringField(value, 'endedAt')];
  if (id === undefined || session === undefined || last === undefined || endedAt === undefined) {
    return undefined;
  }
  const end: RunEnd = { v: RUN_END_FORMAT, id, session, last, endedAt };
  return quiet ? { ...end, v: RUN_END_QUIET_FORMAT, quiet } : end;
}

/** The end record of run `id`, or undefined while it has none (it still waits or runs, or died with no end). */
export async function readRunEnd(files: Pick<Files, 'read'>, detachedDir: string, id: string): Promise<RunEnd | undefined> {
  const text = await files.read(runEndPathOf(detachedDir, id));
  return text === undefined ? undefined : parseRunEnd(text);
}

/** Writes the end record of a run, written whole, and removes those older than {@link RUN_END_KEEP_MS}, so the folder stays small. */
export async function keepRunEnd(files: Pick<Files, 'write' | 'list' | 'read' | 'remove'>, detachedDir: string, end: RunEnd): Promise<void> {
  await files.write(runEndPathOf(detachedDir, end.id), formatRunEnd(end));
  const dir = runEndsDirOf(detachedDir);
  const oldest = Date.parse(end.endedAt) - RUN_END_KEEP_MS;
  for (const name of await files.list(dir)) {
    if (!name.endsWith(RUN_END_SUFFIX)) {
      continue;
    }
    const path = join(dir, name);
    const text = await files.read(path);
    const old = text === undefined ? undefined : parseRunEnd(text);
    if (old !== undefined && Date.parse(old.endedAt) < oldest) {
      await files.remove(path);
    }
  }
}
