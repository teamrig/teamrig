import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { outsideText } from './outside-text.ts';
import { checkedPostText, openPostText, postLength, postLine, postSays, PostText } from './post-text.ts';

const WORDS = 'words of ours';

describe('PostText', () => {
  it('gives its text back to the opener as it was, the empty one too', () => {
    for (const text of [WORDS, '', 'a\r\nb ']) {
      assert.equal(openPostText(checkedPostText(text)), text);
    }
  });

  it('says how long its text is, and whether a text a host shows is the same, without giving it out', () => {
    const post = checkedPostText(WORDS);
    assert.equal(postLength(post), WORDS.length);
    assert.equal(postSays(post, outsideText(WORDS)), true);
    assert.equal(postSays(post, outsideText('other words')), false);
  });

  it('gives its text on one plain line, for the screen of its writer', () => {
    assert.equal(postLine(checkedPostText('two\nlines')).split('\n').length, 1);
    assert.match(postLine(checkedPostText('two\nlines')), /two.*lines/u);
  });

  it('shows its text to nothing else', () => {
    const post = checkedPostText(WORDS);
    assert.deepEqual([String(post), JSON.stringify(post), Object.keys(post)], ['[object Object]', '{}', []]);
  });

  /** Each `@ts-expect-error` below fails the typecheck once its line stops being an error; the run shows what untyped code meets. */
  it('is not to be had without the check: no string, no look-alike and no constructor stands in for one', () => {
    // @ts-expect-error a string is no checked text
    assert.throws(() => openPostText(WORDS), TypeError);
    // @ts-expect-error nor is an object of the same shape
    assert.throws(() => openPostText({ text: WORDS }), TypeError);
    // @ts-expect-error the constructor is private
    assert.ok(new PostText(WORDS) instanceof PostText);
  });
});
