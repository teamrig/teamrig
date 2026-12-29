import { isOutsideText } from './outside-text.ts';

/**
 * What a checked port is made of (`heldTracker`, `heldCodeHost` and the others): a port as its connector built it, but for the reads
 * that give text someone outside wrote, each of which ends as failed when the connector did not hold that text. The
 * types already ask for a held text, but a connector is loaded at run time and may have been built without them.
 */

/** What a text is to its reader, beside the value the connector gave for it. */
export type GivenText = readonly [what: string, value: unknown];

type Failed = { readonly kind: 'failed'; readonly reason: string };

/** Why a read is not taken: the `connector` and the first of `texts` that is not held, never a word of it; undefined when all are. */
export function unheldReason(connector: string, texts: readonly GivenText[]): string | undefined {
  const unheld = texts.find(([, value]) => !isOutsideText(value));
  return unheld === undefined ? undefined : `the ${connector} connector gave ${unheld[0]} it did not hold: it must pass each text it reads through outsideText`;
}

/** `result`, or the failed read that says why it is not taken (`unheldReason`). */
export function heldOrFailed<T>(connector: string, result: T, texts: readonly GivenText[]): T | Failed {
  const reason = unheldReason(connector, texts);
  return reason === undefined ? result : { kind: 'failed', reason };
}

/** Reads of a port, checked: one the connector leaves out stays undefined. */
type ReadsOf<Port> = { readonly [Name in keyof Port]?: Port[Name] | undefined };

/**
 * `port` with `reads` in place of its own and all else as the connector built it. A proxy and not a copy, so a
 * capability added to the port later is never lost here, and a port that is a class instance keeps its methods. Each
 * method runs on the port itself, since one with private fields refuses any other `this`.
 */
export function withReads<Port extends object>(port: Port, reads: ReadsOf<Port>): Port {
  // The proxy stands on an empty object: over a frozen port the language would refuse any value but the port's own.
  const shell: Port = Object.create(port);
  return new Proxy(shell, {
    get(_shell, name): unknown {
      if (Object.hasOwn(reads, name)) {
        return Reflect.get(reads, name);
      }
      const value: unknown = Reflect.get(port, name);
      return typeof value === 'function' ? value.bind(port) : value;
    },
  });
}
