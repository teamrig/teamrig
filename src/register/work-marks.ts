import type { RegisterEvent } from './events.ts';

/** A session at work on a task of its own at a moment. */
export interface WorkMark {
  readonly session: string;
  readonly task: string;
  /** When, in ms. */
  readonly at: number;
}

/** A task's owner, as a folded task holds it. */
export interface OwnedTask {
  readonly owner: string;
}

/**
 * What each session worked, from one register's events in write order: a status change or an update that a task's
 * owner of that moment wrote on it marks that the owner worked it then. A create never marks, as a task handed to an
 * owner is no work of theirs yet, nor does anyone else's event, nor a move or an import. The owner is followed through
 * the hand-overs, so the update that hands a task on still marks for the owner who wrote it. `atStart` holds each task
 * as it stood before the first event, whose create the events then lack. The marks at `since` (ms) or after, oldest
 * first. Pure.
 */
export function workMarksOf(events: Iterable<RegisterEvent>, since: number, atStart: ReadonlyMap<string, OwnedTask>): readonly WorkMark[] {
  const owners = new Map([...atStart].map(([id, task]) => [id, task.owner]));
  const marks: WorkMark[] = [];
  for (const event of events) {
    switch (event.type) {
      case 'create':
        owners.set(event.id, event.task.owner);
        break;
      case 'status':
      case 'update': {
        const at = Date.parse(event.at);
        if (owners.get(event.id) === event.by && at >= since) {
          marks.push({ session: event.by, task: event.id, at });
        }
        if (event.type === 'update' && event.changes.owner !== undefined) {
          owners.set(event.id, event.changes.owner);
        }
        break;
      }
      case 'moved':
      case 'imported':
        break;
    }
  }
  return marks.sort((a, b) => a.at - b.at);
}
