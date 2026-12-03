import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BOX_MAX_COLS, BOX_MIN_COLS, boxWidth, cellsOf, drawBox, fitCells, type BoxContent } from './box.ts';

const ESC = '\u001b';

/** One placed line of a drawing: where the cursor was moved and what was written there, styles taken out. */
interface Placed {
  readonly row: number;
  readonly column: number;
  readonly text: string;
}

/** The lines `drawn` places, in order, after checking it saves the cursor first and puts it back last. */
function placedOf(drawn: string): Placed[] {
  assert.ok(drawn.startsWith(`${ESC}7`), 'saves the cursor first');
  assert.ok(drawn.endsWith(`${ESC}8`), 'puts the cursor back last');
  const moves = [...drawn.slice(2, -2).matchAll(new RegExp(`${ESC}\\[(\\d+);(\\d+)H([^${ESC}]*(?:${ESC}\\[\\d+m[^${ESC}]*)*)`, 'gu'))];
  return moves.map(([, row, column, text]) => ({ row: Number(row), column: Number(column), text: (text ?? '').replace(new RegExp(`${ESC}\\[\\d+m`, 'gu'), '') }));
}

const CONTENT: BoxContent = {
  title: 'teamrig · alpha',
  sections: [
    { heading: 'Working on', rows: ['T3 p1 Building'] },
    { heading: 'Up next', rows: [] },
  ],
  footer: 'Esc or Ctrl+] closes',
};

describe('boxWidth', () => {
  it('takes half a wide terminal up to its widest, at least its narrowest, and all of a narrower one', () => {
    assert.equal(boxWidth(200), BOX_MAX_COLS);
    assert.equal(boxWidth(80), 40);
    assert.equal(boxWidth(BOX_MIN_COLS + 10), BOX_MIN_COLS);
    assert.equal(boxWidth(BOX_MIN_COLS - 1), BOX_MIN_COLS - 1);
  });
});

describe('fitCells', () => {
  it('pads a short text and cuts a long one with an ellipsis, counting wide characters as two cells', () => {
    assert.equal(fitCells('ab', 4), 'ab  ');
    assert.equal(fitCells('abcdef', 4), 'abc…');
    assert.equal(fitCells('日本語', 4), '日… ');
    assert.equal(cellsOf('e\u0301'.slice(1)), 0);
    assert.equal(cellsOf('😀'), 2);
  });
});

describe('drawBox', () => {
  it('frames the title, each section with its count and rows, and the footer at the top right', () => {
    const placed = placedOf(drawBox(CONTENT, { cols: 80, rows: 24 }));
    assert.deepEqual(
      placed.map(({ row, text }) => [row, text]),
      [
        [1, `┌─ teamrig · alpha ${'─'.repeat(20)}┐`],
        [2, `│ ${'Working on (1)'.padEnd(36)} │`],
        [3, `│ ${'  T3 p1 Building'.padEnd(36)} │`],
        [4, `│ ${'Up next (0)'.padEnd(36)} │`],
        [5, `│ ${'  none'.padEnd(36)} │`],
        [6, `└─ Esc or Ctrl+] closes ${'─'.repeat(15)}┘`],
      ],
    );
    assert.ok(placed.every(({ column, text }) => column === 41 && [...text].length === 40));
  });

  it('draws a notice above the sections', () => {
    const placed = placedOf(drawBox({ ...CONTENT, notice: 'could not read the register' }, { cols: 80, rows: 24 }));
    assert.equal(placed[1]?.text, `│ ${'could not read the register'.padEnd(36)} │`);
  });

  it('draws the version band first, inverse, above the notice, and keeps it when the rows run out', () => {
    const band = 'teamrig 1.3.0 is out';
    const drawn = drawBox({ ...CONTENT, band, notice: 'could not read the register' }, { cols: 80, rows: 5 });
    const placed = placedOf(drawn);
    assert.deepEqual(
      placed.slice(1, -1).map(({ text }) => text),
      [`│ ${band.padEnd(36)} │`, `│ ${'could not read the register'.padEnd(36)} │`, `│ ${'  +4 more'.padEnd(36)} │`],
    );
    assert.ok(drawn.includes(`${ESC}[7m${band.padEnd(36)}${ESC}[27m`), 'the band draws inverse, and only the band');
  });

  it('writes the band as plain characters, never to the terminal', () => {
    const drawn = drawBox({ ...CONTENT, band: `v9 ${ESC}[2Jwipe` }, { cols: 100, rows: 24 });
    assert.ok(!drawn.includes(`${ESC}[2J`), 'no screen erase');
  });

  it('cuts what does not fit the rows to a line saying how many more there are', () => {
    const rows = Array.from({ length: 10 }, (_, index) => `T${index + 1} p2 Task`);
    const placed = placedOf(drawBox({ ...CONTENT, sections: [{ heading: 'Up next', rows }] }, { cols: 80, rows: 6 }));
    assert.equal(placed.length, 6);
    assert.deepEqual(
      placed.slice(1, -1).map(({ text }) => text.slice(2).trimEnd().replace(/ │$/u, '').trimEnd()),
      ['Up next (10)', '  T1 p2 Task', '  T2 p2 Task', '  +8 more'],
    );
  });

  it('writes the escapes and controls of register text as plain characters, never to the terminal', () => {
    const drawn = drawBox({ ...CONTENT, title: `x${ESC}]0;owned\u0007`, sections: [{ heading: 'Up next', rows: [`T1 p2 ${ESC}[2Jwipe`] }] }, { cols: 100, rows: 24 });
    assert.ok(!drawn.includes(`${ESC}]`), 'no operating system command');
    assert.ok(!drawn.includes(`${ESC}[2J`), 'no screen erase');
    assert.ok(!drawn.includes('\u0007'), 'no bell');
    assert.match(drawn, /T1 p2 \\x1b\[2Jwipe/u);
  });

  it('draws nothing on a screen too small for a box', () => {
    assert.equal(drawBox(CONTENT, { cols: 6, rows: 24 }), '');
    assert.equal(drawBox(CONTENT, { cols: 80, rows: 2 }), '');
  });
});
