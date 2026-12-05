import { KIT_NAME } from '../core/home.ts';
import type { SessionAsk } from '../core/session-asks.ts';
import type { TimeZone } from '../core/zone.ts';
import type { Task } from '../register/fold.ts';
import type { ParkRules } from '../register/park.ts';
import type { TasksElsewhere } from '../register/tree.ts';
import { waitContext, waitsText } from '../register/waits.ts';
import { waitedOnByOthers } from '../register/waited-on.ts';
import { wipHold, type WipFocus } from '../register/wip.ts';
import { startableTasks } from './day-start.ts';
import { taskListText, type WakeRest } from './decide.ts';
import { isExemptFromRest, restExemptionOf } from './exempt.ts';

/**
 * A session whose task goes waiting keeps working its other tasks. `set` to waiting records a keep-working ask
 * for the task's owner (a `SessionAsk` in `paths.keepWorkingAsks`); the session's next stop takes it and, while the
 * task still waits and the session owns work it can start, blocks once to send it to that work, never in the budget's
 * quiet hours or while its budget holds it or a short day pauses it (`wakeRestOf`; the day-start wake brings it back
 * to its work). Work it can start
 * is its own task it can go on with besides the waiting one (`startableTasks`), so a task not started yet that comes
 * after the waiting one, directly or through another unfinished task, stays untouched, and so does one the WIP rule
 * would hold at its start (`wipHold`): a push to work the rule holds behind ranked work, or behind a class's spent
 * share of the week, leaves the session either breaking that order or looping on the hook (T2822). With nothing it
 * can start, the turn ends as it would. A session pushed once is not pushed again within {@link KEEP_WORKING_GAP_MS}
 * of that push (T2538, T2217 F4): a second push that hour mostly met a session already on that work, and woke a short
 * turn that only ended again.
 */

/** The least time between two keep-working pushes to one session. */
export const KEEP_WORKING_GAP_MS = 60 * 60_000;

/** The waiting task, and the session's work it can start meanwhile, most urgent first. */
export interface KeepWorking {
  readonly waiting: Task;
  readonly startable: readonly Task[];
}

export interface KeepWorkingInput {
  readonly tasks: ReadonlyMap<string, Task>;
  /** The tasks the team tree's other registers hold, which a wait or an `after` may name. */
  readonly elsewhere: TasksElsewhere;
  readonly session: string;
  readonly ask: SessionAsk;
  readonly now: number;
  /** The team's clock, for the times its waits name. */
  readonly zone: TimeZone;
  /** Where the session stands against its budget (`wakeRestOf`). */
  readonly rest: WakeRest;
  readonly parking: ParkRules;
  /** The WIP rule's focus config, its exempt owner source and the classes past their share of the week. */
  readonly focus: WipFocus;
  readonly ownerSource: string;
  readonly spentClasses: ReadonlySet<string>;
  /** When the session was last pushed to keep working, in ms; undefined when it never was or the record is unreadable. */
  readonly lastPushAt: number | undefined;
}

/**
 * What the ask sends the session to; undefined in quiet hours or while its budget holds or a short day pauses it,
 * once the task stopped waiting or changed hands, within the hour after its last push, or with nothing it can start.
 * A hold that yields still sends it to the work another session waits on, and to that alone (`restExemptionOf`, T4948).
 */
export function keepWorkingOf(input: KeepWorkingInput): KeepWorking | undefined {
  const { tasks, elsewhere, session, ask, now, zone, rest, parking, focus, ownerSource, spentClasses, lastPushAt } = input;
  if (lastPushAt !== undefined && now - lastPushAt < KEEP_WORKING_GAP_MS) {
    return undefined;
  }
  const waiting = tasks.get(ask.task);
  const exemption = rest.held ? restExemptionOf(rest, Number.POSITIVE_INFINITY, tasks, elsewhere) : undefined;
  if (rest.quiet || (rest.held && exemption === undefined) || waiting?.owner !== session || waiting.status !== 'waiting') {
    return undefined;
  }
  const context = waitContext(tasks, new Date(now), zone, elsewhere);
  const waitedOn = waitedOnByOthers(tasks, elsewhere);
  const startsNow = (task: Task): boolean => wipHold({ task, status: 'in-progress', spentClasses, waitedOn }, tasks.values(), context, focus, ownerSource) === undefined;
  const allowed = (task: Task): boolean => !rest.held || isExemptFromRest(task, exemption);
  const startable = startableTasks(tasks, elsewhere, session, now, zone, parking).filter((task) => task.id !== waiting.id && allowed(task) && startsNow(task));
  return startable.length === 0 ? undefined : { waiting, startable };
}

/**
 * The Stop hook's block reason: work the tasks that do not come after the waiting one, most urgent first. A lead that
 * keeps to its boundary (`leadBoundary`) hands code work to the session owning its area instead of starting it (T2822).
 */
export function keepWorkingReason(session: string, work: KeepWorking, zone: TimeZone, handsOutCode: boolean): string {
  const { waiting, startable } = work;
  const list = `plan order (\`${KIT_NAME} list --session ${session}\`)`;
  const how = handsOutCode
    ? `Hand code work to the session owning its area (\`${KIT_NAME} update <id> --owner <session>\`) and work the rest in ${list}; `
    : `Work it now in ${list}; `;
  return (
    `${waiting.id} waits (${waitsText(waiting.waits, zone)}), and you own work that does not come after it: ${taskListText(startable)}. ` +
    `${how}leave a task that is the same change as ${waiting.id}, and say so in one line. ` +
    'If you already work one and wait on a background step, end the turn again.'
  );
}
