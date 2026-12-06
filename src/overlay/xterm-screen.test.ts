import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { penOf, redrawOf, xtermModuleOf, xtermScreens, type BufferCell, type ScreenBuffer, type XtermModule } from './xterm-screen.ts';

const ESC = '\u001b';
const CLEAR = `${ESC}[0m${ESC}[H${ESC}[2J`;

interface CellStyle {
  readonly width?: number;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly inverse?: boolean;
  readonly fg?: { readonly kind: 'palette' | 'rgb'; readonly colour: number };
  readonly bg?: { readonly kind: 'palette' | 'rgb'; readonly colour: number };
}

/** A cell as xterm.js gives it, from its text and style. */
function cell(chars: string, style: CellStyle = {}): BufferCell {
  const flag = (on: boolean | undefined): number => (on === true ? 1 : 0);
  return {
    getWidth: () => style.width ?? 1,
    getChars: () => chars,
    isBold: () => flag(style.bold),
    isDim: () => 0,
    isItalic: () => flag(style.italic),
    isUnderline: () => 0,
    isBlink: () => 0,
    isInverse: () => flag(style.inverse),
    isInvisible: () => 0,
    isStrikethrough: () => 0,
    isFgRGB: () => style.fg?.kind === 'rgb',
    isFgPalette: () => style.fg?.kind === 'palette',
    getFgColor: () => style.fg?.colour ?? -1,
    isBgRGB: () => style.bg?.kind === 'rgb',
    isBgPalette: () => style.bg?.kind === 'palette',
    getBgColor: () => style.bg?.colour ?? -1,
  };
}

/** A buffer whose lines are `rows` of cells (missing cells past a row's end), from line `viewportY`. */
function buffer(rows: readonly (readonly BufferCell[])[], cursor: { readonly x: number; readonly y: number }, viewportY = 0): ScreenBuffer {
  return {
    cursorX: cursor.x,
    cursorY: cursor.y,
    viewportY,
    getLine: (y: number) => {
      const cells = rows[y];
      return cells === undefined ? undefined : { getCell: (x: number) => cells[x] };
    },
  };
}

const text = (line: string, style: CellStyle = {}): BufferCell[] => [...line].map((chars) => cell(chars, style));

describe('penOf', () => {
  it('gives no parameters for the default pen', () => {
    assert.equal(penOf(cell('a')), '');
  });

  it('gives each style, then the foreground and background in the shortest form their colour has', () => {
    assert.equal(penOf(cell('a', { bold: true, italic: true, inverse: true })), '1;3;7');
    assert.equal(penOf(cell('a', { fg: { kind: 'palette', colour: 1 }, bg: { kind: 'palette', colour: 4 } })), '31;44');
    assert.equal(penOf(cell('a', { fg: { kind: 'palette', colour: 9 }, bg: { kind: 'palette', colour: 15 } })), '91;107');
    assert.equal(penOf(cell('a', { fg: { kind: 'palette', colour: 208 } })), '38;5;208');
    assert.equal(penOf(cell('a', { fg: { kind: 'rgb', colour: 0x12_34_56 }, bg: { kind: 'rgb', colour: 0xff_00_80 } })), '38;2;18;52;86;48;2;255;0;128');
  });
});

describe('redrawOf', () => {
  it('clears the screen, draws each row that holds anything at its place, and puts the cursor back', () => {
    const screen = buffer([text('ready> hi'), [], text('  x  ')], { x: 9, y: 0 });
    assert.equal(redrawOf(screen, { cols: 10, rows: 3 }), `${CLEAR}${ESC}[1;1Hready> hi${ESC}[3;1H  x${ESC}[1;10H`);
  });

  it('sets the pen only where it changes and resets it after a row that ends in a style', () => {
    const red = { fg: { kind: 'palette', colour: 1 } } as const;
    const screen = buffer([[...text('ab', red), ...text('c'), ...text('d', { bold: true })]], { x: 0, y: 0 });
    assert.equal(redrawOf(screen, { cols: 4, rows: 1 }), `${CLEAR}${ESC}[1;1H${ESC}[0;31mab${ESC}[0mc${ESC}[0;1md${ESC}[0m${ESC}[1;1H`);
  });

  it('keeps a trailing blank that carries a colour, and draws an empty cell as a space', () => {
    const screen = buffer([[cell('a'), cell(''), cell(' ', { bg: { kind: 'palette', colour: 2 } })]], { x: 0, y: 0 });
    assert.equal(redrawOf(screen, { cols: 3, rows: 1 }), `${CLEAR}${ESC}[1;1Ha ${ESC}[0;42m ${ESC}[0m${ESC}[1;1H`);
  });

  it('draws a wide character once, skipping the column it covers', () => {
    const screen = buffer([[cell('界', { width: 2 }), cell('', { width: 0 }), cell('!')]], { x: 3, y: 0 });
    assert.equal(redrawOf(screen, { cols: 3, rows: 1 }), `${CLEAR}${ESC}[1;1H界!${ESC}[1;4H`);
  });

  it('reads the rows from the top of the viewport, and only as many as the size holds', () => {
    const screen = buffer([text('old'), text('top'), text('end'), text('below')], { x: 0, y: 1 }, 1);
    assert.equal(redrawOf(screen, { cols: 5, rows: 2 }), `${CLEAR}${ESC}[1;1Htop${ESC}[2;1Hend${ESC}[2;1H`);
  });

  it('stops a row at a cell of no known shape and skips a line of none', () => {
    const screen: ScreenBuffer = { cursorX: 0, cursorY: 0, viewportY: 0, getLine: (y) => (y === 0 ? { getCell: (x: number) => (x === 0 ? cell('a') : { chars: 'b' }) } : 'line') };
    assert.equal(redrawOf(screen, { cols: 2, rows: 2 }), `${CLEAR}${ESC}[1;1Ha${ESC}[1;1H`);
  });
});

/**
 * @xterm/headless's Terminal as a spec drives it: it keeps its options, writes and resizes, and shows `active`. Like
 * @xterm/headless 6, its buffer getter throws unless the terminal was made with allowProposedApi on.
 */
class FakeTerminal {
  static made: FakeTerminal[] = [];
  readonly options: unknown;
  readonly written: string[] = [];
  readonly resized: [number, number][] = [];
  disposed = false;
  private shown: unknown = { active: buffer([text('hi')], { x: 2, y: 0 }) };

  constructor(options: unknown) {
    this.options = options;
    FakeTerminal.made.push(this);
  }

  get buffer(): unknown {
    const options = this.options;
    if (!(typeof options === 'object' && options !== null && 'allowProposedApi' in options && options.allowProposedApi === true)) {
      throw new Error('You must set the allowProposedApi option to true to use proposed API');
    }
    return this.shown;
  }

  set buffer(shown: unknown) {
    this.shown = shown;
  }

  write(data: string, callback: () => void): void {
    this.written.push(data);
    setImmediate(callback);
  }

  resize(cols: number, rows: number): void {
    this.resized.push([cols, rows]);
  }

  dispose(): void {
    this.disposed = true;
  }
}

const FAKE_MODULE: XtermModule = { Terminal: FakeTerminal };

function lastMade(): FakeTerminal {
  const made = FakeTerminal.made.at(-1);
  assert.ok(made !== undefined, 'no terminal was made');
  return made;
}

describe('xtermModuleOf', () => {
  it("takes Terminal from a CommonJS module's default exports, or from the module itself", () => {
    assert.equal(xtermModuleOf({ default: { Terminal: FakeTerminal } })?.Terminal, FakeTerminal);
    assert.equal(xtermModuleOf({ Terminal: FakeTerminal })?.Terminal, FakeTerminal);
  });

  it('gives undefined for a module with no Terminal class', () => {
    for (const loaded of [undefined, 'xterm', { default: { Terminal: 1 } }, { Screen: FakeTerminal }]) {
      assert.equal(xtermModuleOf(loaded), undefined, String(loaded));
    }
  });
});

describe('xtermScreens', () => {
  it('makes a terminal of the size, keeping no scrollback, with the proposed API its buffer needs', () => {
    xtermScreens(FAKE_MODULE).make({ cols: 100, rows: 30 });
    assert.deepEqual(lastMade().options, { cols: 100, rows: 30, scrollback: 0, allowProposedApi: true });
  });

  it('resolves a write once the terminal took it, and passes resizes and its end on', async () => {
    const screen = xtermScreens(FAKE_MODULE).make({ cols: 10, rows: 2 });
    const terminal = lastMade();
    await screen.write(`${ESC}[2Jhi`);
    screen.resize({ cols: 20, rows: 5 });
    screen.dispose();
    assert.deepEqual([terminal.written, terminal.resized, terminal.disposed], [[`${ESC}[2Jhi`], [[20, 5]], true]);
  });

  it('redraws the active buffer at the size it was last given', () => {
    const screen = xtermScreens(FAKE_MODULE).make({ cols: 10, rows: 2 });
    screen.resize({ cols: 4, rows: 1 });
    assert.equal(screen.redraw(), `${CLEAR}${ESC}[1;1Hhi${ESC}[1;3H`);
  });

  it('throws on a buffer of no known shape, and when the module makes no terminal of the known shape', () => {
    const screen = xtermScreens(FAKE_MODULE).make({ cols: 10, rows: 2 });
    lastMade().buffer = { active: { getLine: 'no' } };
    assert.throws(() => screen.redraw(), /@xterm\/headless shows no buffer of the known shape/u);
    class Empty {}
    assert.throws(() => xtermScreens({ Terminal: Empty }).make({ cols: 1, rows: 1 }), /@xterm\/headless made no terminal of the known shape/u);
  });
});
