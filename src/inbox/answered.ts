import { MS_PER_MINUTE } from '../core/time.ts';
import type { TimeZone } from '../core/zone.ts';
import type { Flag } from '../register/check.ts';
import type { Task } from '../register/fold.ts';
import { ACTIVE_STATUSES } from '../register/model.ts';
import { unansweredAsks } from '../register/tree.ts';
import { postedAt, senderOf } from './inbox.ts';
import { namesTask } from './task-lines.ts';

/** An owner's inbox lines, as {@link answeredFlags} reads them. */
export type LinesOf = (owner: string) => readonly string[];

/** The owners whose inboxes {@link answeredFlags} reads: those of active tasks with a decision or approval no answer met yet. */
export function askingOwners(tasks: Iterable<Task>): string[] {
  return [...new Set([...tasks].filter((task) => ACTIVE_STATUSES.includes(task.status) && unansweredAsks(task).length > 0).map((task) => task.owner))];
}

/**
 * ANSWERED? (T6311, T4325 option C): an active task with a decision or approval no answer met yet in the register
 * ({@link unansweredAsks}), whose waited-on party posted a line naming the task to the task owner's inbox since its
 * waits began (`waitsAt`, taken to the minute an inbox line is stamped with). The register is the one source of a
 * task's status and the inbox only a notice, so this flags and never moves the task: its owner reads the line and sets
 * the next status, or waits again when the line only says the answer is coming. One flag per task, on the newest such
 * line.
 */
export function answeredFlags(tasks: Iterable<Task>, linesOf: LinesOf, zone: TimeZone): Flag[] {
  return [...tasks].flatMap((task) => {
    const parties = new Set(unansweredAsks(task).map((ask) => ask.who));
    if (!ACTIVE_STATUSES.includes(task.status) || parties.size === 0) {
      return [];
    }
    const since = Math.floor(Date.parse(task.waitsAt) / MS_PER_MINUTE) * MS_PER_MINUTE;
    const answer = linesOf(task.owner)
      .flatMap((line) => {
        const who = senderOf(line);
        const at = postedAt(line);
        return who !== undefined && at !== undefined && parties.has(who) && at.getTime() >= since && namesTask(line, task.id) ? [{ who, at }] : [];
      })
      .reduce<{ who: string; at: Date } | undefined>((newest, line) => (newest === undefined || line.at >= newest.at ? line : newest), undefined);
    return answer === undefined
      ? []
      : [{ kind: 'ANSWERED?' as const, task, detail: `${answer.who} posted a line naming it ${zone.shortMinute(answer.at)}: read it (show ${task.id}), then set its next status or wait again` }];
  });
}
