import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasUnprintable, plainLine, printable, unseenCounts, withUnseenShown } from './printable.ts';

describe('plainLine', () => {
  it('turns control and format characters into spaces, so outside text stays one plain line', () => {
    assert.equal(plainLine('  Fix\u001b[2J the\u202e login\r\nnow\t '), 'Fix [2J the login now');
  });
});

describe('printable', () => {
  it('leaves text with no control character as it is, non-ASCII letters included', () => {
    assert.equal(printable('src/a b/naïve-файл.ts'), 'src/a b/naïve-файл.ts');
  });

  it('writes a newline, a carriage return and a tab as their short escapes', () => {
    assert.equal(printable('a\nCLEAN acme/web#7\r\tb'), 'a\\nCLEAN acme/web#7\\r\\tb');
  });

  it('writes ESC, NUL, DEL and a C1 control as \\xNN, so no escape sequence reaches the terminal', () => {
    assert.equal(printable('\u001b[31mred\u0000\u007f\u009b2J'), '\\x1b[31mred\\x00\\x7f\\x9b2J');
  });
});

describe('printable: bidi marks', () => {
  it('writes each bidi format mark as \\uNNNN, so a line draws in the order it holds (T3016)', () => {
    assert.equal(printable('a\u202eb\u2066c\u2069d\u200e\u200f\u061c'), 'a\\u202eb\\u2066c\\u2069d\\u200e\\u200f\\u061c');
  });

  it('leaves right-to-left letters, which are text and not marks', () => {
    assert.equal(printable('שלום مرحبا'), 'שלום مرحبا');
  });
});

describe('printable: characters that draw as nothing', () => {
  it('writes the zero-width space, joiners, word joiner and byte order mark as \\uNNNN, the soft hyphen as \\xad', () => {
    assert.equal(
      printable('a\u200bb\u200cc\u200dd\u2060e\ufefff\u00adg'),
      'a\\u200bb\\u200cc\\u200dd\\u2060e\\ufefff\\xadg',
    );
  });

  it('writes a tag character, past the basic plane, as one \\u{NNNNN} escape', () => {
    assert.equal(printable('ok\u{e0041}\u{e007f}'), 'ok\\u{e0041}\\u{e007f}');
  });

  it('writes the line and paragraph separators, which some readers break a line on, as \\uNNNN', () => {
    assert.equal(printable('one\u2028two\u2029three'), 'one\\u2028two\\u2029three');
  });

  it('leaves an emoji past the basic plane, which is text and draws', () => {
    assert.equal(printable('ship it 🚀'), 'ship it 🚀');
  });
});

describe('hasUnprintable', () => {
  it('is true for a control or a bidi mark and false for plain text', () => {
    assert.equal(hasUnprintable('ok \u001b[2J'), true);
    assert.equal(hasUnprintable('ok \u202e'), true);
    assert.equal(hasUnprintable('the release plan · naïve'), false);
  });

  it('is true for each character that draws as nothing', () => {
    for (const hidden of ['\u200b', '\ufeff', '\u00ad', '\u{e0041}', '\u2028', '\u2029']) {
      assert.equal(hasUnprintable(`ok${hidden}`), true, JSON.stringify(hidden));
    }
  });
});

describe('hasUnprintable: joiners a script or an emoji needs', () => {
  it('passes a Persian word with a ZWNJ between its letters', () => {
    assert.equal(hasUnprintable('می\u200cخواهم'), false);
  });

  it('passes a Hindi conjunct with a joiner after its virama, and a ZWNJ after one', () => {
    assert.equal(hasUnprintable('क्\u200dष'), false);
    assert.equal(hasUnprintable('क्\u200cष'), false);
  });

  it('passes an emoji ZWJ sequence, after a presentation selector and after a skin tone too', () => {
    assert.equal(hasUnprintable('👩\u200d💻'), false);
    assert.equal(hasUnprintable('❤️\u200d🔥'), false);
    assert.equal(hasUnprintable('👩🏽\u200d💻'), false);
  });

  it('refuses a joiner at an edge, beside a space, in a run, or beside another format character', () => {
    for (const text of ['\u200dab', 'ab\u200c', 'a \u200db', 'a\u200d b', 'a\u200d\u200db', 'a\u200c\u200cb', 'a\u200d\u202eb', 'a\u202e\u200db']) {
      assert.equal(hasUnprintable(text), true, JSON.stringify(text));
    }
  });

  it('still refuses a zero-width space between letters, which no script needs', () => {
    assert.equal(hasUnprintable('a\u200bb'), true);
  });

  it('leaves printable escaping every joiner, for text from outside', () => {
    assert.equal(printable('می\u200cخواهم'), 'می\\u200cخواهم');
  });
});

/** One backslash, and characters that draw as nothing though they are neither control nor format, built at runtime. */
const BACKSLASH = String.fromCodePoint(0x5c);
const DRAWS_NOTHING: readonly (readonly [number, string])[] = [
  [0x034f, 'u034f'],
  [0x115f, 'u115f'],
  [0x2800, 'u2800'],
  [0x3164, 'u3164'],
  [0xfe0f, 'ufe0f'],
  [0xe0100, 'u{e0100}'],
];

describe('withUnseenShown', () => {
  it('writes the characters that draw as nothing and are no format character, which printable leaves', () => {
    for (const [code, escape] of DRAWS_NOTHING) {
      const text = `a${String.fromCodePoint(code)}b`;
      assert.equal(withUnseenShown(text), `a${BACKSLASH}${escape}b`);
      assert.equal(printable(text), text, escape);
    }
  });

  it('writes every character printable writes, as printable does, and leaves plain text', () => {
    const text = `a\t${String.fromCodePoint(0x1b)}[2J${String.fromCodePoint(0x202e)}b${String.fromCodePoint(0x200b)}${String.fromCodePoint(0x2028)}c`;
    assert.equal(withUnseenShown(text), printable(text));
    assert.equal(withUnseenShown('naïve-файл, ship it 🚀'), 'naïve-файл, ship it 🚀');
  });

  it("leaves hasUnprintable passing an emoji's presentation selector, which a team rule may hold", () => {
    assert.equal(hasUnprintable(`${String.fromCodePoint(0x2764, 0xfe0f)} ok`), false);
  });
});

describe('unseenCounts', () => {
  it('counts each unseen character by its escape, and not an escape the text spells out', () => {
    const hidden = String.fromCodePoint(0x200b);
    const text = `a${hidden}b${hidden}${String.fromCodePoint(0xfe0f)} ${BACKSLASH}u202e`;
    assert.deepEqual([...unseenCounts(text)], [
      [`${BACKSLASH}u200b`, 2],
      [`${BACKSLASH}ufe0f`, 1],
    ]);
    assert.equal(unseenCounts('plain text').size, 0);
  });
});
