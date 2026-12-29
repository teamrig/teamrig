import { SecretScanner } from '../core/secrets.ts';
import { insideWordsOf } from '../issues/voice.ts';
import { postGate, type PostGate } from '../outside-text/post-gate.ts';
import { publicWordsOf } from '../public-text/words.ts';

/** What a spec's team keeps out of its posts, beside what no team may post; each is empty unless given. */
export interface KeptOut {
  readonly secretPatterns?: readonly string[];
  readonly sessions?: readonly string[];
  readonly ownerWords?: readonly string[];
}

/** The real gate over a team that keeps out only what `kept` names, for a spec whose code takes a gate. */
export function openPostGate({ secretPatterns = [], sessions = [], ownerWords = [] }: KeptOut = {}): PostGate {
  return postGate({
    scanner: new SecretScanner(secretPatterns),
    sessions: insideWordsOf(sessions.map((id) => ({ id, name: undefined })), []),
    owner: publicWordsOf([], [], { words: ownerWords, allow: [] }),
    withheld: new Set(),
  });
}
