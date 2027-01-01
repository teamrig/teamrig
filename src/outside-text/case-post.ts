import type { PostText } from './post-text.ts';

/**
 * `text`, a fixed one of a conformance case or a connector's own spec, as a tracker's port takes it: passed by the real
 * gate, as a comment of a team that keeps nothing of its own out. A text the gate refuses is thrown as its reason. No
 * command posts with it, as it knows no team's sessions, words or secret patterns.
 */
export async function casePost(text: string): Promise<PostText> {
  // Loaded at the call, since the plugin API exports this and a guard's start reads that whole.
  const [{ SecretScanner }, { publicWordsOf }, { postGate }] = await Promise.all([import('../core/secrets.ts'), import('../public-text/words.ts'), import('./post-gate.ts')]);
  const gate = postGate({ scanner: new SecretScanner([]), sessions: new Set(), owner: publicWordsOf([], [], { words: [], allow: [] }), withheld: () => undefined });
  const gated = gate({ subject: 'the text of the case', kind: 'comment', text });
  if (gated.kind === 'refused') {
    throw new Error(gated.reason);
  }
  return gated.text;
}
