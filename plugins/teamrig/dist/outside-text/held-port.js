import { isOutsideText } from "./outside-text.js";
/** Why a read is not taken: the `connector` and the first of `texts` that is not held, never a word of it; undefined when all are. */
export function unheldReason(connector, texts) {
    const unheld = texts.find(([, value]) => !isOutsideText(value));
    return unheld === undefined ? undefined : `the ${connector} connector gave ${unheld[0]} it did not hold: it must pass each text it reads through outsideText`;
}
/** `result`, or the failed read that says why it is not taken (`unheldReason`). */
export function heldOrFailed(connector, result, texts) {
    const reason = unheldReason(connector, texts);
    return reason === undefined ? result : { kind: 'failed', reason };
}
/**
 * `port` with `reads` in place of its own and all else as the connector built it. A proxy and not a copy, so a
 * capability added to the port later is never lost here, and a port that is a class instance keeps its methods. Each
 * method runs on the port itself, since one with private fields refuses any other `this`.
 */
export function withReads(port, reads) {
    // The proxy stands on an empty object: over a frozen port the language would refuse any value but the port's own.
    const shell = Object.create(port);
    return new Proxy(shell, {
        get(_shell, name) {
            if (Object.hasOwn(reads, name)) {
                return Reflect.get(reads, name);
            }
            const value = Reflect.get(port, name);
            return typeof value === 'function' ? value.bind(port) : value;
        },
    });
}
