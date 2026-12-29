import { SecretScanner } from '../../core/secrets.ts';
import { postGate } from '../../outside-text/post-gate.ts';
import type { PostText } from '../../outside-text/post-text.ts';
import { publicWordsOf } from '../../public-text/words.ts';

/** The gate of a team that keeps nothing of its own out, as a case's texts are fixed ones. */
const GATE = postGate({ scanner: new SecretScanner([]), sessions: new Set(), owner: publicWordsOf([], [], { words: [], allow: [] }), withheld: new Set() });

/** `text` as a port takes a comment; a text the gate refuses fails the case. */
export function postOf(text: string): PostText {
  const gated = GATE({ subject: 'the text of the case', kind: 'comment', text });
  if (gated.kind === 'refused') {
    throw new Error(gated.reason);
  }
  return gated.text;
}
