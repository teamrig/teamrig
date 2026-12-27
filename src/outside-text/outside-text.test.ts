import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isOutsideText, lengthOf, openOutsideText, outsideText, sameText, type OutsideText } from './outside-text.ts';

const WORDS = 'words from outside';
const MARKER = 'Symbol(outside text)';

describe('outsideText', () => {
  it('holds a text its opener gives back as it was, the empty one too', () => {
    for (const raw of [WORDS, '', 'a\u200b\r\nb']) {
      assert.equal(openOutsideText(outsideText(raw)), raw);
    }
  });

  it('makes two holders of one text that are not equal', () => {
    assert.notEqual(outsideText(WORDS), outsideText(WORDS));
  });
});

describe('isOutsideText', () => {
  it('knows a held text from a bare string and from a symbol made elsewhere', () => {
    assert.equal(isOutsideText(outsideText('')), true);
    for (const other of [WORDS, Symbol('outside text'), Symbol.for('outside text'), undefined, null, {}]) {
      assert.equal(isOutsideText(other), false);
    }
  });
});

describe('sameText', () => {
  it('tells the same text from another, held or our own', () => {
    const text = outsideText('needs triage');
    assert.deepEqual([sameText(text, outsideText('needs triage')), sameText(text, 'needs triage')], [true, true]);
    assert.deepEqual([sameText(text, outsideText('Needs triage')), sameText(text, 'needs triage ')], [false, false]);
  });
});

describe('lengthOf', () => {
  it('gives the length of a held text, the empty one too', () => {
    assert.deepEqual([lengthOf(outsideText('needs triage')), lengthOf(outsideText(''))], [12, 0]);
  });
});

/** Each `@ts-expect-error` below fails the typecheck once its line stops being an error; the run shows what untyped code meets. */
describe('an outside text used as a string', () => {
  const held = outsideText(WORDS);
  const maybe: OutsideText | undefined = [held].at(0);
  const either = [held, WORDS].at(0);

  it('goes into no template and no sum', () => {
    // @ts-expect-error a template string takes no symbol
    assert.throws(() => `${held}`, TypeError);
    // @ts-expect-error nor when it may be missing
    assert.throws(() => `${maybe}`, TypeError);
    // @ts-expect-error a sum takes no symbol
    assert.throws(() => '' + held, TypeError);
  });

  it('is taken by nothing that asks for a string', () => {
    const length = (text: string): number => text.length;
    // @ts-expect-error an outside text is no string
    assert.equal(length(held), undefined);
  });

  it('becomes the marker, typed as no string, through String()', () => {
    // @ts-expect-error String() of an outside text gives no string
    const plain: string = String(held);
    // @ts-expect-error nor when it may be missing
    const fromMaybe: string = String(maybe);
    // @ts-expect-error nor when it may be a string already
    const fromEither: string = String(either);
    assert.deepEqual([plain, fromMaybe, fromEither], [MARKER, MARKER, MARKER]);
  });

  it('has no toString to call', () => {
    // @ts-expect-error toString is typed away
    assert.equal(held.toString(), MARKER);
  });

  it('is left out of JSON', () => {
    assert.equal(JSON.stringify({ number: 7, title: held }), '{"number":7}');
  });
});

describe('String() of anything else', () => {
  it('still gives a string', () => {
    const unknown: unknown = 5;
    const texts: readonly string[] = [String(unknown), String(5), String(undefined), String(['a'])];
    assert.deepEqual(texts, ['5', '5', 'undefined', 'a']);
  });
});
