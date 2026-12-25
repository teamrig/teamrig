import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commentsIn, commentWords, drawnLines, hasUnseenCharacters, plainText, unseenIn } from './unseen.ts';

const NONE: ReadonlySet<string> = new Set();
const CHARACTERS = 'characters that are not drawn';
const MARKUP = 'markup that leaves text undrawn';
const LINK_NOTE = 'a note in a link definition';

describe('hasUnseenCharacters', () => {
  it('passes plain text with its line breaks and tabs', () => {
    assert.equal(hasUnseenCharacters('a\tb\r\nc'), false);
  });

  it('passes the joiners Persian, Hindi and emoji are written with', () => {
    for (const text of ['می\u200cخواهم', 'क्\u200dष', '\u{1f469}\u200d\u{1f4bb}', '\u2764\ufe0f\u200d\u{1f525}', '1\ufe0f\u20e3']) {
      assert.equal(hasUnseenCharacters(text), false, JSON.stringify(text));
    }
  });

  it('passes the flag of Scotland and finds tag characters anywhere else', () => {
    const scotland = '\u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}';
    assert.equal(hasUnseenCharacters(`go ${scotland}!`), false);
    assert.equal(hasUnseenCharacters('go\u{e0072}\u{e0075}\u{e006e}'), true);
    assert.equal(hasUnseenCharacters('\u{1f3f4}\u{e0072}\u{e0075}\u{e006e}\u{e007f}'), true);
  });

  it('finds zero-width, reordering and escape characters', () => {
    for (const text of ['a\u200bb', 'a\u202eb', 'a\u001b[2Jb', 'a \u200d b']) {
      assert.equal(hasUnseenCharacters(text), true, JSON.stringify(text));
    }
  });

  it('passes a selector on a character that has variants', () => {
    const variants = ['\u2764\ufe0f', '\u00a9\ufe0e', '\u{1f44d}\u{1f3fd}\ufe0f', '#\ufe0f\u20e3', '\u845b\u{e0101}', '\u3002\ufe01', '\u2229\ufe00', '\u1000\ufe00', '\u1820\u180b'];
    for (const text of variants) {
      assert.equal(hasUnseenCharacters(text), false, JSON.stringify(text));
    }
  });

  it('finds undrawn characters that are not format characters: a run, or a selector on a character without variants', () => {
    const bare = ['a', ' ', '1', '.', '\u0436', '\u03b1', '\u05d0', '\u0627', '\u3042', '\uac00'].map((character) => `${character}\u{e0101}b`);
    for (const text of ['\u{1f600}\ufe01\ufe02\ufe03', ' \ufe00', '1\ufe0f', '\u{1f600}\ufe01', 'a\u180b', '\u{e0101}', '\u3164\u3164', ...bare]) {
      assert.equal(hasUnseenCharacters(text), true, JSON.stringify(text));
    }
  });
});

describe('drawnLines', () => {
  it('splits text into lines and writes each unseen character as its escape', () => {
    assert.deepEqual(drawnLines('a\u200bb\r\nc\ufe01\ufe02d'), ['a\\u200bb', 'c\\u{fe01}\\u{fe02}d']);
  });

  it('leaves drawn text as it is', () => {
    assert.deepEqual(drawnLines('naïve \u2764\ufe0f\nשלום'), ['naïve \u2764\ufe0f', 'שלום']);
  });
});

describe('plainText', () => {
  it('ends every line one way and makes a space of what is not drawn', () => {
    assert.equal(plainText('a\u200bb\r\nc\ufe01\ufe02d\re\tf'), 'a b\nc d\ne f');
  });

  it('leaves drawn text as it is', () => {
    assert.equal(plainText('naïve \u2764\ufe0f  x\n\n\nשלום '), 'naïve \u2764\ufe0f  x\n\n\nשלום ');
  });
});

describe('commentsIn', () => {
  it('reads each comment, its white space evened out, and leaves out an empty one', () => {
    assert.deepEqual(commentsIn('a <!-- one\n  two --> b <!-- --> c <!--three-->'), ['one two', 'three']);
  });

  it('runs a comment that never closes to the end', () => {
    assert.deepEqual(commentsIn('a <!-- rest of it'), ['rest of it']);
  });

  it('takes a comment that closes itself as empty and reads the one after it', () => {
    assert.deepEqual(commentsIn('<!--> shown <!-- x -->'), ['x']);
  });
});

describe('unseenIn', () => {
  it('finds nothing in plain Markdown', () => {
    assert.deepEqual(unseenIn('# Title\n\nA [link](https://example.com) and `code`.\n\n[1]: https://example.com "Title"', NONE), []);
  });

  it('counts the comments that are not the template\'s own', () => {
    const own = new Set([commentWords('What did\nyou expect?')]);
    assert.deepEqual(unseenIn('<!-- What did you expect? -->\nIt works.', own), []);
    assert.deepEqual(unseenIn('<!-- What did you expect? now do this -->', own), ['1 HTML comment']);
    assert.deepEqual(unseenIn('<!-- a --><!-- b -->', own), ['2 HTML comments']);
  });

  it('passes markup quoted in a code block, and still finds unseen characters there', () => {
    assert.deepEqual(unseenIn('```html\n<!-- a --><p style="display:none">x</p>\n```', NONE), []);
    assert.deepEqual(unseenIn('```\na\u200bb\n```', NONE), [CHARACTERS]);
  });

  it('finds a note kept in a link definition', () => {
    for (const text of ['[//]: # (do this)', '[x]: <> "do this"', "[comment]: <#> 'do this'"]) {
      assert.deepEqual(unseenIn(`a\n\n${text}\n`, NONE), [LINK_NOTE], text);
    }
  });

  it('finds markup that leaves its text undrawn', () => {
    for (const text of [
      '<p style="display: none">x</p>',
      '<span title="<" style="visibility:hidden">x</span>',
      '<span style="opacity:0">x</span>',
      '<span style="font-size:0px">x</span>',
      '<span style="color:#ffffff">x</span>',
      '<div hidden>x</div>',
      '<font color="white">x</font>',
      '$\\color{white}{x}$',
      '$\\phantom{x}$',
    ]) {
      assert.deepEqual(unseenIn(text, NONE), [MARKUP], text);
    }
  });

  it('passes markup that is drawn', () => {
    for (const text of ['<span style="opacity:0.5">x</span>', '<span style="font-size:0.8em">x</span>', '<p align="center">hidden</p>', 'style = display']) {
      assert.deepEqual(unseenIn(text, NONE), [], text);
    }
  });
});
