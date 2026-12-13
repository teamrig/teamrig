import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type TextFile, codePointName, hitLine, invisibleHits } from './invisible-chars.ts';

/** The characters are built from their code points: written raw, they would be the very hits this spec plants. */
const char = (codePoint: number): string => String.fromCodePoint(codePoint);
const ZERO_WIDTH_SPACE = char(0x200b);
const ZERO_WIDTH_JOINER = char(0x200d);
const RIGHT_TO_LEFT_OVERRIDE = char(0x202e);
const FIRST_STRONG_ISOLATE = char(0x2068);
const BYTE_ORDER_MARK = char(0xfeff);
const SOFT_HYPHEN = char(0x00ad);
const LINE_SEPARATOR = char(0x2028);
const PARAGRAPH_SEPARATOR = char(0x2029);
const NO_BREAK_SPACE = char(0x00a0);
const GRINNING_FACE = char(0x1f600);
/** A tag character, past U+FFFF, two UTF-16 units long. */
const TAG_A = char(0xe0041);

const file = (path: string, ...lines: readonly string[]): TextFile => ({ path, text: lines.join('\n') });
/** Each hit as `<path>:<line>:<column>: U+XXXX`. */
const hits = (...files: readonly TextFile[]): string[] => invisibleHits(files).map(hitLine);

describe('invisibleHits', () => {
  it('finds every format character and both separators, each by line and column', () => {
    const source = file('src/a.ts', `${BYTE_ORDER_MARK}const a = 1;`, `const b${ZERO_WIDTH_SPACE} = '${RIGHT_TO_LEFT_OVERRIDE}x${FIRST_STRONG_ISOLATE}';`, `a${SOFT_HYPHEN}b${ZERO_WIDTH_JOINER}c`, `one${LINE_SEPARATOR}two${PARAGRAPH_SEPARATOR}`);
    assert.deepEqual(hits(source), [
      'src/a.ts:1:1: U+FEFF',
      'src/a.ts:2:8: U+200B',
      'src/a.ts:2:13: U+202E',
      'src/a.ts:2:15: U+2068',
      'src/a.ts:3:2: U+00AD',
      'src/a.ts:3:4: U+200D',
      'src/a.ts:4:4: U+2028',
      'src/a.ts:4:8: U+2029',
    ]);
  });

  it('counts columns in code points, so a character past U+FFFF moves the next one by one', () => {
    assert.deepEqual(hits(file('docs/a.md', `${TAG_A}x${ZERO_WIDTH_SPACE}`)), ['docs/a.md:1:1: U+E0041', 'docs/a.md:1:3: U+200B']);
  });

  it('passes visible text: letters of every script, emoji, a tab, a carriage return and a no-break space', () => {
    const plain = file('docs/a.md', 'plain ascii', 'שלום, مرحبا, नमस्ते, 你好', 'a\tb\r', `a${NO_BREAK_SPACE}b`, GRINNING_FACE);
    assert.deepEqual(hits(plain), []);
  });

  it('lists the files in the order given, each by its own path', () => {
    assert.deepEqual(hits(file('b.ts', ZERO_WIDTH_SPACE), file('a.ts', 'clean'), file('a.md', '', ZERO_WIDTH_SPACE)), ['b.ts:1:1: U+200B', 'a.md:2:1: U+200B']);
  });

  it('finds nothing in no files', () => {
    assert.deepEqual(hits(), []);
  });
});

describe('codePointName', () => {
  it('spells four hex digits at least, upper case', () => {
    assert.equal(codePointName(0xad), 'U+00AD');
    assert.equal(codePointName(0x200b), 'U+200B');
    assert.equal(codePointName(0xe0041), 'U+E0041');
  });
});
