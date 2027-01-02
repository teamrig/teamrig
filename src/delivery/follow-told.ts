import { join } from 'node:path';
import type { Files } from '../core/files.ts';

/** How the lead is told of a wait on a task: a plain inbox line, or one that wakes the lead since nobody can end the wait. */
export type ToldKind = 'plain' | 'urgent';

/**
 * Which followed tasks the lead was told of (T8255), one mark file per task and kind, so the many steps
 * held behind one task, in one dispatcher or several, post one line between them. The marks are in the team's delivery
 * folder, never beside the host lock: every team on the host shares that lock, and task ids repeat between teams.
 */
export class FollowTold {
  private readonly files: Pick<Files, 'read' | 'createExclusive' | 'remove'>;
  private readonly dir: string;

  constructor(files: Pick<Files, 'read' | 'createExclusive' | 'remove'>, dir: string) {
    this.files = files;
    this.dir = dir;
  }

  private pathOf(task: string, kind: ToldKind): string {
    return join(this.dir, `${task}.${kind}`);
  }

  /**
   * Claims the one line about `task` for `session`: true for the single caller that now posts it. A plain line told
   * before does not stop an urgent one, as the task may have lost its owner since; an urgent one stops both.
   */
  async claim(task: string, kind: ToldKind, session: string): Promise<boolean> {
    if (kind === 'plain' && (await this.files.read(this.pathOf(task, 'urgent'))) !== undefined) {
      return false;
    }
    return this.files.createExclusive(this.pathOf(task, kind), `${session}\n`);
  }

  /** Gives a claim back, its line not posted, so the next step to wait that long tells of the task. */
  async giveBack(task: string, kind: ToldKind): Promise<void> {
    await this.files.remove(this.pathOf(task, kind));
  }

  /** Forgets that the lead was told of `task`, which has landed: set back to work later, it is told of again. */
  async landed(task: string): Promise<void> {
    await this.giveBack(task, 'plain');
    await this.giveBack(task, 'urgent');
  }
}
