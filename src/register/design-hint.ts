import type { Task } from './fold.ts';

/** A title that opens as a design does: "Design ..." or "Technical design ...", a whole word, in any case. */
const DESIGN_TITLE = /^\s*(?:technical\s+)?design\b/iu;

/**
 * The hint that asks to mark a task a design (T7233): a task no one gave a type (`type` null) whose title opens with
 * "Design" or "Technical design" is most likely a design to review, so it names the command that marks it one. A typed
 * task gets no hint, and a title that only mentions a design further on ("Fix the design page") gets none either.
 */
export function designHint(task: Pick<Task, 'id' | 'type' | 'title'>): string | undefined {
  if (task.type !== null || !DESIGN_TITLE.test(task.title)) {
    return undefined;
  }
  return `${task.id} looks like a design: mark it with teamrig update ${task.id} --type design`;
}
