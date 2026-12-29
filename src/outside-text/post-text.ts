/**
 * A text of ours that may leave for a host: the gate every post passes (`post-gate.ts`) is the only maker of one, so a
 * port method that takes a `PostText` cannot be handed a text nobody checked. The field is a private one of the
 * language, not only of its types: no other class is taken for it, and no code reads the text but through the opener.
 */

import { plainLine } from '../core/printable.ts';
import { sameText, type OutsideText } from './outside-text.ts';

let make: (text: string) => PostText;
let read: (post: PostText) => string;

export class PostText {
  readonly #text: string;

  private constructor(text: string) {
    this.#text = text;
  }

  static {
    make = (text) => new PostText(text);
    read = (post) => post.#text;
  }
}

/** Holds `text` as checked. For the gate alone: the check of a post is what the name says. */
export function checkedPostText(text: string): PostText {
  return make(text);
}

/** The text, for the connector that sends it. Anything the gate did not make, a string too, throws. */
export function openPostText(post: PostText): string {
  return read(post);
}

/** How long the text is, for a line that says it. */
export function postLength(post: PostText): number {
  return read(post).length;
}

/** The text on one plain line, for the writer's own screen. */
export function postLine(post: PostText): string {
  return plainLine(read(post));
}

/** Whether `held`, a text a host shows, already says what `post` does. */
export function postSays(post: PostText, held: OutsideText): boolean {
  return sameText(held, read(post));
}
