import { privateShapeIn } from '../core/private-shapes.ts';
import type { SecretScanner } from '../core/secrets.ts';

/**
 * A task id such as T12, alone or after a team (`bravo/T12`). Task ids number one team's own list, so they mean
 * nothing on an issue host and look out of place there: nothing teamrig posts shows one, and an issue and its task
 * are matched by the task's ref instead, which is never posted.
 */
const TASK_ID = /\bT\d+\b/u;

/** The first task id `text` names, or undefined when it names none. */
export function taskIdIn(text: string): string | undefined {
  return TASK_ID.exec(text)?.[0];
}

/** Why `text` tells what only the team may read: a secret's shape first, then private data. */
export function privateRefusal(subject: string, text: string, scanner: SecretScanner): string | undefined {
  const secret = scanner.refusal(subject, text);
  if (secret !== undefined) {
    return secret;
  }
  const shape = privateShapeIn(text);
  return shape === undefined ? undefined : `${subject} holds private data (${shape.description}): take it out, as a post may be read by anyone`;
}

/** Why `text` names one of the team's own task ids, which a reader outside the team cannot look up. */
export function taskIdRefusal(subject: string, text: string): string | undefined {
  const named = taskIdIn(text);
  return named === undefined ? undefined : `${subject} names the task id ${named}: a task id is the team's own, so nothing posted shows one (name issues by #number)`;
}
