import { SecretScanner } from '../core/secrets.ts';
import type { DiscussionDraft, IssueDraft, LabelPost, LabelSpec } from '../issues/host.ts';
import { insideWordsOf } from '../issues/voice.ts';
import { postGate, type PostGate, type PostKind } from '../outside-text/post-gate.ts';
import type { PostText } from '../outside-text/post-text.ts';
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
    withheld: () => undefined,
  });
}

/** `text` as the open gate passes it, for a spec that hands a port its post; a text the gate refuses fails the spec. */
export function postOf(text: string, kind: PostKind = 'comment'): PostText {
  const gated = openPostGate()({ subject: 'the text of the spec', kind, text });
  if (gated.kind === 'refused') {
    throw new Error(gated.reason);
  }
  return gated.text;
}

/** An issue to open as a spec writes it, its title and body plain. */
export type WrittenDraft = Omit<IssueDraft, 'title' | 'body'> & { readonly title: string; readonly body: string };

/** `written` as a host is handed it to open. A blank text goes as the one kind that passes one, for a port's own refusal. */
export function draftOf({ title, body, ...rest }: WrittenDraft): IssueDraft {
  const post = (text: string): PostText => postOf(text, text.trim() === '' ? 'label-description' : 'issue');
  return { ...rest, title: post(title), body: post(body) };
}

/** A discussion to open as a spec writes it, its title and body plain. */
export type WrittenDiscussion = Omit<DiscussionDraft, 'title' | 'body'> & { readonly title: string; readonly body: string };

/** `written` as a host is handed it to open. */
export function discussionDraftOf({ title, body, ...rest }: WrittenDiscussion): DiscussionDraft {
  return { ...rest, title: postOf(title), body: postOf(body) };
}

/** `spec` as a host is handed it to make. */
export function labelPostOf({ name, color, description }: LabelSpec): LabelPost {
  return { name: postOf(name, 'label'), color, description: postOf(description, 'label-description') };
}
