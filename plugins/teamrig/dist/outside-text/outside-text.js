/**
 * Text someone outside wrote, held so that no code can print, store or pass it on by accident: a connector makes one
 * of every text it reads, and only the gateway (`gateway.ts`) and the hash (`hash.ts`) open it. It is a symbol, not an
 * object, because the language itself refuses to put a symbol into a string: a template or a `+` fails the typecheck,
 * and throws where no typecheck ran. `String()` gives a fixed marker, never the text, and is typed so its result is no
 * string either.
 */
/** What `String()` and a debugger show in place of the text. */
const MARKER = 'outside text';
const TEXTS = new WeakMap();
export function isOutsideText(value) {
    return typeof value === 'symbol' && TEXTS.has(value);
}
/** Holds `raw`, a text as its connector read it. Two holders of one text are not equal: `sameText` compares them. */
export function outsideText(raw) {
    const held = Symbol(MARKER);
    TEXTS.set(held, raw);
    if (!isOutsideText(held)) {
        throw new Error('an outside text was not held');
    }
    return held;
}
/** The text itself. For the gateway and the hash alone: the boundaries check refuses this name in any other file. */
export function openOutsideText(text) {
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
export function sameText(text, other) {
    return openOutsideText(text) === (isOutsideText(other) ? openOutsideText(other) : other);
}
export function lengthOf(text) {
    return openOutsideText(text).length;
}
