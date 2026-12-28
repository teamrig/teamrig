import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMark } from '../../../plugin-api/index.ts';
import { splitBody } from './split.ts';

function textsOf(text: string, length: number, marks: readonly ChatMark[] = []): readonly string[] {
  return splitBody({ text, marks }, { length, marks: 100 }).map((part) => part.text);
}

describe('splitBody', () => {
  it('leaves a body of exactly the limit whole', () => {
    assert.deepEqual(textsOf('one two', 7), ['one two']);
  });

  it('cuts at a blank line before any later line or space', () => {
    assert.deepEqual(textsOf('aa\n\nbb\ncc dd', 11), ['aa\n\n', 'bb\ncc dd']);
  });

  it('cuts before a list item where there is no blank line', () => {
    const marks: readonly ChatMark[] = [{ kind: 'list', start: 5, end: 12 }];
    assert.deepEqual(textsOf('head\nitem\nxy zz', 11, marks), ['head\n', 'item\nxy zz']);
  });

  it('cuts after a line, else after a space', () => {
    assert.deepEqual(textsOf('aa bb\ncc dd', 9), ['aa bb\n', 'cc dd']);
    assert.deepEqual(textsOf('aa bb cc', 7), ['aa bb ', 'cc']);
  });

  it('cuts hard where nothing else is, and never inside a surrogate pair', () => {
    assert.deepEqual(textsOf('abcdef', 4), ['abcd', 'ef']);
    assert.deepEqual(textsOf('abc😀d', 4), ['abc', '😀d']);
  });

  it('gives parts that joined are the text, each within the limit', () => {
    const text = Array.from({ length: 60 }, (_, at) => `word${String(at)}${at % 7 === 0 ? '\n' : ' '}`).join('');
    const parts = textsOf(text, 40);
    assert.equal(parts.join(''), text);
    assert.ok(parts.every((part) => part.length <= 40));
  });

  it('leaves out a part of white space alone', () => {
    assert.deepEqual(textsOf('abcd    ', 4), ['abcd']);
  });

  it('moves a mark with its text, and puts one over a cut on both sides', () => {
    const marks: readonly ChatMark[] = [{ kind: 'bold', start: 3, end: 8 }, { kind: 'link', start: 9, end: 11, target: 'https://example.com' }];
    assert.deepEqual(splitBody({ text: 'aa bb cc dd', marks }, { length: 6, marks: 100 }), [
      { text: 'aa bb ', marks: [{ kind: 'bold', start: 3, end: 6 }] },
      { text: 'cc dd', marks: [{ kind: 'bold', start: 0, end: 2 }, { kind: 'link', start: 3, end: 5, target: 'https://example.com' }] },
    ]);
  });

  it('ends a part before the mark past the most one part carries', () => {
    const marks: readonly ChatMark[] = [0, 2, 4].map((start) => ({ kind: 'bold', start, end: start + 1 }));
    assert.deepEqual(splitBody({ text: 'a b c', marks }, { length: 100, marks: 2 }).map((part) => part.text), ['a b ', 'c']);
  });
});
