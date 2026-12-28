/**
 * Text someone outside wrote, held so that no code can print, store or pass it on by accident: a connector makes one
 * of every text it reads, and only the gateway (`gateway.ts`) and the hash (`hash.ts`) open it. It is a symbol, not an
 * object, because the language itself refuses to put a symbol into a string: a template or a `+` fails the typecheck,
 * and throws where no typecheck ran. `String()` gives a fixed marker, never the text, and is typed so its result is no
 * string either.
 */

declare const HELD: unique symbol;

export type OutsideText = symbol & { readonly [HELD]: true; readonly toString: never; readonly description: never };

/** `unknown` for a type that is or may be an `OutsideText`, `never` for every other, `any` included. */
type MayHold<T> = 0 extends 1 & T ? never : [Extract<T, OutsideText>] extends [never] ? never : unknown;

declare global {
  interface StringConstructor {
    /** An outside text made a string is still no string, so the typecheck refuses whatever takes the result as one. */
    <T>(value: T & MayHold<T>): OutsideText;
  }
}

/** What `String()` and a debugger show in place of the text. */
const MARKER = 'outside text';

const TEXTS = new WeakMap<symbol, string>();

export function isOutsideText(value: unknown): value is OutsideText {
  return typeof value === 'symbol' && TEXTS.has(value);
}

/** Holds `raw`, a text as its connector read it. Two holders of one text are not equal: `sameText` compares them. */
export function outsideText(raw: string): OutsideText {
  const held: symbol = Symbol(MARKER);
  TEXTS.set(held, raw);
  if (!isOutsideText(held)) {
    throw new Error('an outside text was not held');
  }
  return held;
}

/** The text itself. For the gateway and the hash alone: the boundaries check refuses this name in any other file. */
export function openOutsideText(text: OutsideText): string {
  const raw = TEXTS.get(text);
  if (raw === undefined) {
    throw new TypeError('not an outside text: it was not made by outsideText');
  }
  return raw;
}

/**
 * Whether `text` is, character for character, `other`: another outside text, or a string of our own such as a label's
 * name. This and `lengthOf` stand here and not in the gateway because the plugin API loads both, and must not load the
 * screen with them.
 */
export function sameText(text: OutsideText, other: OutsideText | string): boolean {
  return openOutsideText(text) === (isOutsideText(other) ? openOutsideText(other) : other);
}

export function lengthOf(text: OutsideText): number {
  return openOutsideText(text).length;
}
