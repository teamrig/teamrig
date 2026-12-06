// The overlay's screen model over @xterm/headless (T6118): xterm.js with no screen, fed what the AI CLI draws. The
// package is loaded by src/overlay/packages.ts at run time, never imported here, so this file names only the calls it
// makes and checks each object before using it. The redraw is built here from the buffer's cells, colours and styles
// included (xterm.js's own serializer is a second package, not one security read). Nothing here writes the screen
// anywhere but the string redraw() answers.
import { isRecord } from '../core/guards.ts';
import type { PtySize } from './pty.ts';
import type { ScreenModel, ScreenModelMaker } from './screen.ts';

/** One cell of xterm.js's buffer, the calls the redraw makes. */
export interface BufferCell {
  getWidth(): number;
  getChars(): string;
  isBold(): number;
  isDim(): number;
  isItalic(): number;
  isUnderline(): number;
  isBlink(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
  isFgRGB(): boolean;
  isFgPalette(): boolean;
  getFgColor(): number;
  isBgRGB(): boolean;
  isBgPalette(): boolean;
  getBgColor(): number;
}

/** One line of the buffer: a cell by its column, else undefined past its end. */
export interface BufferLine {
  getCell(x: number): unknown;
}

/** The buffer the screen shows now (the normal or the alternate one). */
export interface ScreenBuffer {
  readonly cursorX: number;
  readonly cursorY: number;
  readonly viewportY: number;
  getLine(y: number): unknown;
}

/** The calls of @xterm/headless's Terminal this adapter makes. */
interface HeadlessTerminal {
  write(data: string, callback: () => void): void;
  resize(cols: number, rows: number): void;
  dispose(): void;
  readonly buffer: unknown;
}

/** @xterm/headless's Terminal class, a constructor the module check found. */
export interface XtermModule {
  readonly Terminal: new (...args: readonly unknown[]) => unknown;
}

const CELL_CALLS = ['getWidth', 'getChars', 'isBold', 'isDim', 'isItalic', 'isUnderline', 'isBlink', 'isInverse', 'isInvisible', 'isStrikethrough', 'isFgRGB', 'isFgPalette', 'getFgColor', 'isBgRGB', 'isBgPalette', 'getBgColor'] as const;

function isFunction(value: unknown): value is (...args: readonly unknown[]) => unknown {
  return typeof value === 'function';
}

/** A class to construct: JavaScript tells a class from a function only by trying, so a module's export is taken on its type. */
function isConstructor(value: unknown): value is new (...args: readonly unknown[]) => unknown {
  return typeof value === 'function';
}

function isBufferCell(value: unknown): value is BufferCell {
  return isRecord(value) && CELL_CALLS.every((name) => isFunction(value[name]));
}

function isBufferLine(value: unknown): value is BufferLine {
  return isRecord(value) && isFunction(value['getCell']);
}

function isScreenBuffer(value: unknown): value is ScreenBuffer {
  return isRecord(value) && isFunction(value['getLine']) && ['cursorX', 'cursorY', 'viewportY'].every((name) => typeof value[name] === 'number');
}

function isHeadlessTerminal(value: unknown): value is HeadlessTerminal {
  return isRecord(value) && ['write', 'resize', 'dispose'].every((name) => isFunction(value[name])) && isRecord(value['buffer']);
}

/** The buffer a terminal shows now, else undefined. */
function activeBufferOf(terminal: HeadlessTerminal): ScreenBuffer | undefined {
  const buffer = terminal.buffer;
  const active = isRecord(buffer) ? buffer['active'] : undefined;
  return isScreenBuffer(active) ? active : undefined;
}

/** @xterm/headless's module as loaded, else undefined: a CommonJS module loaded by import holds its exports under default. */
export function xtermModuleOf(loaded: unknown): XtermModule | undefined {
  if (!isRecord(loaded)) return undefined;
  const exports = isRecord(loaded['default']) ? loaded['default'] : loaded;
  const terminal = exports['Terminal'];
  return isConstructor(terminal) ? { Terminal: terminal } : undefined;
}

/** A colour's SGR parameters: `base` 30 for the foreground, 40 for the background; none for the default colour. */
function colourParams(base: 30 | 40, isRgb: boolean, isPalette: boolean, colour: number): string[] {
  if (isRgb) {
    return [String(base + 8), '2', String((colour >> 16) & 0xff), String((colour >> 8) & 0xff), String(colour & 0xff)];
  }
  if (!isPalette) return [];
  if (colour < 8) return [String(base + colour)];
  if (colour < 16) return [String(base + 60 + colour - 8)];
  return [String(base + 8), '5', String(colour)];
}

/** The SGR parameters after a reset that give `cell`'s style and colours; none for the default pen. */
export function penOf(cell: BufferCell): string {
  const styles: [number, string][] = [
    [cell.isBold(), '1'],
    [cell.isDim(), '2'],
    [cell.isItalic(), '3'],
    [cell.isUnderline(), '4'],
    [cell.isBlink(), '5'],
    [cell.isInverse(), '7'],
    [cell.isInvisible(), '8'],
    [cell.isStrikethrough(), '9'],
  ];
  const params = [
    ...styles.filter(([on]) => on !== 0).map(([, param]) => param),
    ...colourParams(30, cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor()),
    ...colourParams(40, cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor()),
  ];
  return params.join(';');
}

const RESET = '\u001b[0m';

/** One row's cells, the blank cells of the default pen at its end left out (the cleared screen shows them already). */
function rowOf(line: BufferLine, cols: number): string {
  const cells: { readonly chars: string; readonly pen: string }[] = [];
  for (let x = 0; x < cols; x += 1) {
    const cell = line.getCell(x);
    if (!isBufferCell(cell)) break;
    // The second half of a wide character: its first half drew both columns.
    if (cell.getWidth() === 0) continue;
    cells.push({ chars: cell.getChars() === '' ? ' ' : cell.getChars(), pen: penOf(cell) });
  }
  let end = cells.length;
  while (end > 0 && cells[end - 1]?.chars === ' ' && cells[end - 1]?.pen === '') end -= 1;
  let text = '';
  let pen = '';
  for (const cell of cells.slice(0, end)) {
    if (cell.pen !== pen) {
      text += cell.pen === '' ? RESET : `\u001b[0;${cell.pen}m`;
      pen = cell.pen;
    }
    text += cell.chars;
  }
  return pen === '' ? text : `${text}${RESET}`;
}

/**
 * The bytes that clear the terminal and draw `buffer`'s screen of `size` on it, then put the cursor where the
 * program left it, the pen reset. The program's own pen for its next text is not part of xterm.js's public buffer, so
 * a program that draws after the redraw without setting its colours draws in the default ones.
 */
export function redrawOf(buffer: ScreenBuffer, size: PtySize): string {
  let out = `${RESET}\u001b[H\u001b[2J`;
  for (let y = 0; y < size.rows; y += 1) {
    const line = buffer.getLine(buffer.viewportY + y);
    if (!isBufferLine(line)) continue;
    const row = rowOf(line, size.cols);
    if (row !== '') out += `\u001b[${String(y + 1)};1H${row}`;
  }
  return `${out}\u001b[${String(buffer.cursorY + 1)};${String(buffer.cursorX + 1)}H`;
}

class XtermScreen implements ScreenModel {
  private readonly terminal: HeadlessTerminal;
  private size: PtySize;

  constructor(terminal: HeadlessTerminal, size: PtySize) {
    this.terminal = terminal;
    this.size = size;
  }

  write(data: string): Promise<void> {
    return new Promise((resolve) => {
      this.terminal.write(data, resolve);
    });
  }

  resize(size: PtySize): void {
    this.terminal.resize(size.cols, size.rows);
    this.size = size;
  }

  redraw(): string {
    const buffer = activeBufferOf(this.terminal);
    if (buffer === undefined) {
      throw new Error('@xterm/headless shows no buffer of the known shape');
    }
    return redrawOf(buffer, this.size);
  }

  dispose(): void {
    this.terminal.dispose();
  }
}

/**
 * Makes screen models over xterm.js, keeping no scrollback: the overlay draws over the screen alone, and every line
 * kept is more of what the AI CLI printed held in memory. Throws when the module makes no terminal of the known shape.
 */
export function xtermScreens(module: XtermModule): ScreenModelMaker {
  return {
    make(size: PtySize): ScreenModel {
      // allowProposedApi: @xterm/headless 6 marks buffer (with parser, unicode and markers) as proposed API, and its
      // getter throws unless this is on; the redraw reads the buffer, so without it no screen model works.
      const made = new module.Terminal({ cols: size.cols, rows: size.rows, scrollback: 0, allowProposedApi: true });
      if (!isHeadlessTerminal(made)) {
        throw new Error('@xterm/headless made no terminal of the known shape');
      }
      return new XtermScreen(made, size);
    },
  };
}
