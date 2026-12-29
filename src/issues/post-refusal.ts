import { privateShapeIn } from '../core/private-shapes.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { taskIdIn } from './posted.ts';

/** The longest comment GitHub takes; another host's limit is checked by the host itself. */
export const MAX_COMMENT = 65_536;

/** The longest label name GitHub takes. */
export const MAX_LABEL = 50;

/** Why `label` is no label name a host takes, or undefined when it is one: holding a control character, empty, padded or too long. */
export function labelRefusal(label: string): string | undefined {
  if (/\p{Cc}/u.test(label)) {
    return `the label ${JSON.stringify(label)} holds a control character`;
  }
  if (label.trim() === '') {
    return 'a label name is empty';
  }
  if (label.trim() !== label) {
    return `the label ${JSON.stringify(label)} starts or ends with a space`;
  }
  return label.length > MAX_LABEL ? `the label ${JSON.stringify(label)} is ${label.length} characters, over the ${MAX_LABEL} a label may hold` : undefined;
}

/**
 * Why `text` may not be posted as `subject`, or undefined when it may: it is empty, too long, carries a secret
 * shape or private data (a home folder path, an e-mail address: core/private-shapes.ts), or names a task id (a team's
 * own number, which means nothing on the host: posted.ts). A refusal names the shape, never the text.
 */
export function postRefusal(subject: string, text: string, scanner: SecretScanner): string | undefined {
  return lengthRefusal(subject, text) ?? privateRefusal(subject, text, scanner) ?? taskIdRefusal(subject, text);
}

/** Why `text` is no length a comment may have: nothing but white space, or over MAX_COMMENT. */
export function lengthRefusal(subject: string, text: string): string | undefined {
  if (text.trim() === '') {
    return `${subject} is empty`;
  }
  return text.length > MAX_COMMENT ? `${subject} is ${text.length} characters, over the ${MAX_COMMENT} a comment may hold` : undefined;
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
