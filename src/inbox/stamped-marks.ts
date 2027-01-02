import type { Files } from '../core/files.ts';
import { indexMarks, type InboxMark } from './marks.ts';
import { inboxMarkLogOf } from './store.ts';

/** The team's read marks as one look at their log found them: each session's newest, and the lines left out. */
export interface MarksLook {
  readonly byArea: ReadonlyMap<string, InboxMark>;
  readonly unreadable: number;
  readonly newer: number;
}

interface HeldLook {
  readonly stamp: string | undefined;
  readonly look: Promise<MarksLook>;
}

/**
 * The team's read marks for a reader that asks again and again, one inbox after another: each ask stamps the log, and
 * reads it only when the stamp moved. The stamp is taken before the read, so a mark landing between the two leaves the
 * look newer than its stamp, never older, and the next ask reads once more.
 */
export class StampedMarks {
  private readonly files: Files;
  private readonly path: string;
  private held: HeldLook | undefined;

  constructor(files: Files, path: string) {
    this.files = files;
    this.path = path;
  }

  async look(): Promise<MarksLook> {
    const stamp = await this.files.stamp(this.path);
    if (this.held !== undefined && this.held.stamp === stamp) {
      return await this.held.look;
    }
    const held: HeldLook = { stamp, look: this.read() };
    this.held = held;
    try {
      return await held.look;
    } catch (error) {
      if (this.held === held) {
        this.held = undefined;
      }
      throw error;
    }
  }

  private async read(): Promise<MarksLook> {
    const { marks, unreadable, newer } = await inboxMarkLogOf(this.files, this.path).read();
    return { byArea: indexMarks(marks).byArea, unreadable, newer };
  }
}
