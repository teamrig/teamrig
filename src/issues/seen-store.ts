import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { ID_PATTERN, ID_RULE } from '../core/ids.ts';
import { ISSUE_REF_PREFIX } from '../register/model.ts';
import { targetText, type IssueTarget } from './host.ts';
import { formatSeen, parseSeen, type Seen } from './seen.ts';

/**
 * Each session's marks of the threads it read (T3211), one small file per session in the team state: a read keeps a
 * mark, and the check before a write reads it. Two runs of one session that save at once can lose the earlier one's
 * marks; a lost mark only has the next write on that thread ask for a read again, the safe way.
 */

/** The most marks a session keeps, the newest by their read: about 300 bytes each, so a file stays near 150 kB. */
export const SEEN_KEEP = 500;

/** The ref a thread's mark is kept by, the one its task has: `gh:owner/name#n`. */
export function seenRef(target: IssueTarget): string {
  return `${ISSUE_REF_PREFIX}${targetText(target)}`;
}

export class SeenStore {
  private readonly files: Pick<Files, 'read' | 'write'>;
  private readonly dir: string;

  constructor(files: Pick<Files, 'read' | 'write'>, dir: string) {
    this.files = files;
    this.dir = dir;
  }

  /** The session's marks, by ref: none when it has read nothing, or its file is damaged. */
  async marks(session: string): Promise<Map<string, Seen>> {
    return parseSeen((await this.files.read(this.pathOf(session))) ?? '');
  }

  /**
   * Keeps `entries` in the session's marks, each in place of its ref's, the others as the file holds them now (not as
   * this run first read them, so another run's marks stay), the newest SEEN_KEEP of them.
   */
  async keep(session: string, entries: readonly Seen[]): Promise<void> {
    if (entries.length === 0) {
      return;
    }
    const marks = await this.marks(session);
    for (const entry of entries) {
      marks.set(entry.ref, entry);
    }
    const newest = [...marks.values()].sort((one, other) => other.at - one.at).slice(0, SEEN_KEEP);
    await this.files.write(this.pathOf(session), formatSeen(new Map(newest.map((entry) => [entry.ref, entry]))));
  }

  private pathOf(session: string): string {
    if (!ID_PATTERN.test(session)) {
      throw new Error(`Session id "${session}" is not valid: ${ID_RULE}.`);
    }
    return join(this.dir, `${session}.json`);
  }
}
