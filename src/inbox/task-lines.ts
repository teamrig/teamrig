import type { TimeZone } from '../core/zone.ts';
import { TASK_ID } from '../register/model.ts';
import { lineOnClock, postedAt, type Inboxes } from './inbox.ts';

/** An inbox line that names a task: one however many inboxes it was posted to, with each area that got it. */
export interface TaskLine {
  readonly line: string;
  readonly to: readonly string[];
}

/** The task id as a whole word of the team's own ids: `T5` in `T5,` or `task:T5`, never in `T50` or `web/T5`. */
function naming(id: string): RegExp {
  return new RegExp(`(?<![\\w/])${id}(?!\\d)`);
}

/** Whether `line` names task `id` as a whole word of the team's own ids; never for a string that is no task id. */
export function namesTask(line: string, id: string): boolean {
  return TASK_ID.test(id) && naming(id).test(line);
}

/**
 * Every line of the team's inboxes that names task `id`, in the order posted (T1196). A scope correction sent by line
 * then reaches the task's `show`, not only the handover of the session that read it, which a rewrite can drop
 * (T1189). Nothing for a string that is no task id.
 */
export async function taskLinesOf(inboxes: Inboxes, id: string): Promise<TaskLine[]> {
  if (!TASK_ID.test(id)) {
    return [];
  }
  const names = naming(id);
  const receivers = new Map<string, string[]>();
  for (const area of await inboxes.areas()) {
    for (const line of (await inboxes.lines(area)) ?? []) {
      if (names.test(line)) {
        receivers.set(line, [...(receivers.get(line) ?? []), area]);
      }
    }
  }
  const at = (line: string): number => postedAt(line)?.getTime() ?? 0;
  return [...receivers].map(([line, to]) => ({ line, to })).sort((a, b) => at(a.line) - at(b.line));
}

/** `inbox lines naming T5 (2):`, then each line on the team's clock with who got it; nothing when no line names it. */
export function formatTaskLines(id: string, lines: readonly TaskLine[], zone: TimeZone): string[] {
  if (lines.length === 0) {
    return [];
  }
  return [`inbox lines naming ${id} (${lines.length}):`, ...lines.map(({ line, to }) => `  ${lineOnClock(line, zone)} (to ${to.join(', ')})`)];
}
