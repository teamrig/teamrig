import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import type { TeamPaths } from '../core/home.ts';
import { lastCloseOf, readSessionLog, sessionLogLine, type CloseRecord } from './log.ts';

/**
 * The close a closer is about to make, `<team>/state/closing/<id>.json` each, as the session log will say it (T8281).
 * A closer logs a close only once it saw the AI CLI gone, which can come seconds later or never (it died, its look at
 * the processes hung), while the tab's launcher must say at the AI CLI's end whether it crashed. So the closer writes
 * this before the end, and the launcher reads it. It is no session-log line, as that log is append-only and its newest
 * close means closed: an end that failed would leave a live session read as closed.
 */

/**
 * How long a mark explains its session's end: past the slowest end (a process list and a kill of up to 30 s each,
 * asked and then forced), so a mark whose closer died before its end never hides a later crash.
 */
export const CLOSE_MARK_FRESH_MS = 5 * 60_000;

/** Each session's close mark. Ids are session ids, checked by the roster, so they are safe in a path. */
export class CloseMarks {
  private readonly files: Files;
  private readonly folder: string;

  constructor(files: Files, paths: Pick<TeamPaths, 'closing'>) {
    this.files = files;
    this.folder = paths.closing;
  }

  /** Marks `close` as about to happen, over any older mark of its session. */
  async write(close: CloseRecord): Promise<void> {
    await this.files.write(this.pathOf(close.session), sessionLogLine(close));
  }

  /** The close marked for `id` at or after `since` and still fresh at `now`; undefined when none is. */
  async read(id: string, since: number, now: number): Promise<CloseRecord | undefined> {
    const text = await this.files.read(this.pathOf(id));
    const close = text === undefined ? undefined : lastCloseOf(readSessionLog(text).records, id);
    if (close === undefined) {
      return undefined;
    }
    const at = Date.parse(close.at);
    return at >= since && now - at <= CLOSE_MARK_FRESH_MS ? close : undefined;
  }

  /** Drops the session's mark: its close is logged, or its end failed. */
  async drop(id: string): Promise<void> {
    await this.files.remove(this.pathOf(id));
  }

  pathOf(id: string): string {
    return join(this.folder, `${id}.json`);
  }
}
