import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { outsideText } from '../outside-text/outside-text.ts';
import { assertSameHeld } from './held-texts.ts';

const FOUND = { issues: [{ number: 7, title: outsideText('Login fails') }], more: false };

/** The message of the failure comparing `actual` with FOUND gives, or undefined when they are the same. */
function failure(actual: unknown): string | undefined {
  try {
    assertSameHeld(actual, FOUND);
    return undefined;
  } catch (error) {
    assert.ok(error instanceof assert.AssertionError);
    return error.message;
  }
}

describe('assertSameHeld', () => {
  it('takes two holders of the same words as equal, wherever they stand', () => {
    assert.equal(failure({ issues: [{ number: 7, title: outsideText('Login fails') }], more: false }), undefined);
  });

  it('refuses other words, naming the field and neither text', () => {
    const message = failure({ issues: [{ number: 7, title: outsideText('Logout hangs') }], more: false });
    assert.match(message ?? '', /title/u);
    assert.doesNotMatch(message ?? '', /Login|Logout/u);
  });

  it('refuses the same words in a bare string, a missing text and any other field that differs', () => {
    assert.notEqual(failure({ issues: [{ number: 7, title: 'Login fails' }], more: false }), undefined);
    assert.notEqual(failure({ issues: [{ number: 7 }], more: false }), undefined);
    assert.notEqual(failure({ issues: [], more: false }), undefined);
    assert.notEqual(failure({ ...FOUND, more: true }), undefined);
  });

  it('compares a value that is no plain object as it is', () => {
    assert.throws(() => {
      assertSameHeld(new Map([['a', 1]]), new Map([['a', 2]]));
    }, assert.AssertionError);
  });
});
