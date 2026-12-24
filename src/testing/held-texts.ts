import assert from 'node:assert/strict';
import { isRecord } from '../core/guards.ts';
import { sameText } from '../outside-text/gateway.ts';
import { isOutsideText } from '../outside-text/outside-text.ts';

/** What stands for an outside text once it is compared: a record, so no string a value holds reads as one. */
interface Compared {
  readonly outsideText: string;
}

const SAME: Compared = { outsideText: 'the same on both sides' };

/** Whether `value` is a plain object: a Map or a Date has no fields to walk, and is compared as it is. */
function isPlain(value: unknown): value is Readonly<Record<string, unknown>> {
  return isRecord(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** `value` with each outside text in it replaced by whether `other` holds the same one at the same place. */
function compared(value: unknown, other: unknown, side: string): unknown {
  if (isOutsideText(value)) {
    return isOutsideText(other) && sameText(value, other) ? SAME : { outsideText: `the ${side} one, which the other side does not hold` };
  }
  if (Array.isArray(value)) {
    const others: readonly unknown[] = Array.isArray(other) ? other : [];
    return value.map((item: unknown, at) => compared(item, others[at], side));
  }
  if (isPlain(value)) {
    const others = isPlain(other) ? other : {};
    return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, compared(field, others[name], side)]));
  }
  return value;
}

/**
 * `assert.deepEqual` for values that hold outside texts, which are equal by their words and not by who holds them. A
 * bare string is never equal to a held one, so a spec that expects a held text proves its reader held it. A failure
 * names the field that differs and never the text.
 */
export function assertSameHeld(actual: unknown, expected: unknown): void {
  assert.deepEqual(compared(actual, expected, 'actual'), compared(expected, actual, 'expected'));
}
