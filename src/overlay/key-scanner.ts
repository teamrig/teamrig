// Finds the overlay key in what the person's terminal sends (T6118). The key counts only where the person pressed it:
// never inside an escape sequence, a terminal's reply to a query (OSC, DCS, APC, PM, SOS: an OSC reply may end with
// BEL), or a bracketed paste, whose text is the person's data, not a key. Pieces may split anywhere, so the scanner
// keeps its state from one piece to the next.

import { win32KeyOf } from './win32-input.ts';

const ESC = '\u001b';
const BEL = '\u0007';
/** CAN and SUB cancel a sequence in progress. */
const CANCELS = '\u0018\u001a';
/** After ESC, these start a string that runs to its terminator: OSC, DCS, SOS, PM, APC. */
const STRING_STARTS = ']PX^_';
const PASTE_START = '200~';
const PASTE_END = '201~';
/** Kitty keyboard protocol modifier bits for Caps Lock and Num Lock, which say nothing about what was pressed. */
const LOCK_BITS = 64 | 128;
const CTRL_BIT = 4;
/** Kitty key event type of a press; 2 is a repeat, 3 a release. */
const PRESS = 1;

/**
 * The one key teamrig reads, as a terminal sends it: a control byte, with the kitty keyboard protocol on `CSI <code>;5u`,
 * or in Windows' win32-input-mode a key event whose character is that byte (src/overlay/win32-input.ts).
 */
export interface OverlayKey {
  /** The byte a terminal sends for the key, a C0 control that no terminal reply carries. */
  readonly bytes: string;
  /** The key's code in the kitty keyboard protocol: the unshifted character's code point. */
  readonly kittyCode: number;
  /** Its name, as the view's footer shows it. */
  readonly name: string;
}

/**
 * Ctrl+]: no supported AI CLI binds it by default, and it is the byte 0x1d (GS), which no terminal reply carries;
 * telnet and serial consoles use it the same way, to step out of a session. Ctrl+G was taken before: it is BEL, which
 * ends OSC replies, and an AI CLI binds it to its external editor.
 */
export const DEFAULT_OVERLAY_KEY: OverlayKey = { bytes: '\u001d', kittyCode: 0x5d, name: 'Ctrl+]' };

/** A piece of input: text to send on as it is, or the key. */
export type ScannedPart = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'key' };

type State = 'ground' | 'escape' | 'csi' | 'string' | 'stringEscape';

/** Splits input into text and the key, keeping escape-sequence and paste state across pieces. */
export class KeyScanner {
  private readonly key: OverlayKey;
  private state: State = 'ground';
  private pasting = false;
  /** The CSI's parameter and intermediate bytes read so far. */
  private csiBody = '';
  /**
   * The CSI's text held back while it may still be the key's kitty form; null once it was sent on (its ESC came in an
   * earlier piece, or the piece ended inside it), so the rest of it passes as it comes.
   */
  private held: string | null = null;

  constructor(key: OverlayKey) {
    this.key = key;
  }

  /**
   * Scans one piece. A piece that is a lone ESC is the Esc key: terminals send it alone, so the scanner does not read
   * the next piece as a sequence.
   */
  scan(data: string): ScannedPart[] {
    const parts: ScannedPart[] = [];
    let text = '';
    for (const char of data) {
      const read = this.read(char, text.endsWith(ESC));
      if (read.dropEsc) {
        text = text.slice(0, -1);
      }
      if (read.key) {
        if (text !== '') {
          parts.push({ kind: 'text', text });
        }
        text = '';
        parts.push({ kind: 'key' });
      }
      text += read.text;
    }
    if (this.held !== null) {
      // A piece ending inside a CSI: send on what came, so a lone Alt+[ never waits on the next key.
      text += this.held;
      this.held = null;
    }
    if (data === ESC) {
      this.state = 'ground';
    }
    if (text !== '') {
      parts.push({ kind: 'text', text });
    }
    return parts;
  }

  /** Reads one character: what to send on, whether it was the key, and whether the ESC before it is now held. */
  private read(char: string, escInPiece: boolean): { text: string; key: boolean; dropEsc: boolean } {
    const pass = { text: char, key: false, dropEsc: false };
    switch (this.state) {
      case 'ground':
        if (char === ESC) {
          this.state = 'escape';
          return pass;
        }
        return char === this.key.bytes && !this.pasting ? { text: '', key: true, dropEsc: false } : pass;
      case 'escape':
        return this.afterEscape(char, escInPiece);
      case 'csi':
        return this.inCsi(char);
      case 'string':
        if (char === BEL || CANCELS.includes(char)) {
          this.state = 'ground';
        } else if (char === ESC) {
          this.state = 'stringEscape';
        }
        return pass;
      case 'stringEscape':
        // ESC \ is the string terminator; ESC with anything else ends the string and starts a new sequence.
        if (char === '\\') {
          this.state = 'ground';
          return pass;
        }
        return this.afterEscape(char, escInPiece);
    }
  }

  private afterEscape(char: string, escInPiece: boolean): { text: string; key: boolean; dropEsc: boolean } {
    if (char === '[') {
      this.state = 'csi';
      this.csiBody = '';
      if (escInPiece) {
        this.held = `${ESC}[`;
        return { text: '', key: false, dropEsc: true };
      }
      return { text: char, key: false, dropEsc: false };
    }
    this.state = STRING_STARTS.includes(char) ? 'string' : 'ground';
    return { text: char, key: false, dropEsc: false };
  }

  private inCsi(char: string): { text: string; key: boolean; dropEsc: boolean } {
    const code = char.codePointAt(0) ?? 0;
    const final = code >= 0x40 && code <= 0x7e;
    if (!final && !CANCELS.includes(char)) {
      // Parameter and intermediate bytes; a control byte inside a CSI is part of it, never the key.
      this.csiBody += char;
      return this.hold(char);
    }
    this.state = 'ground';
    if (char === '~' && `${this.csiBody}~` === PASTE_START) {
      this.pasting = true;
    } else if (char === '~' && `${this.csiBody}~` === PASTE_END) {
      this.pasting = false;
    } else if (char === '_' && this.held !== null && !this.pasting) {
      const event = win32KeyOf(this.csiBody);
      if (event !== null && event.char === this.key.bytes) {
        this.held = null;
        // Its release is dropped too: the AI CLI never saw it pressed.
        return { text: '', key: event.down, dropEsc: false };
      }
    } else if (char === 'u' && this.held !== null && !this.pasting) {
      const event = this.kittyEvent(this.csiBody);
      if (event !== null) {
        this.held = null;
        // A repeat or release of the key is dropped too: the AI CLI never saw it pressed.
        return { text: '', key: event === PRESS, dropEsc: false };
      }
    }
    return this.release(char);
  }

  private hold(char: string): { text: string; key: boolean; dropEsc: boolean } {
    if (this.held === null) {
      return { text: char, key: false, dropEsc: false };
    }
    this.held += char;
    return { text: '', key: false, dropEsc: false };
  }

  /** Sends on the held CSI with its last character. */
  private release(char: string): { text: string; key: boolean; dropEsc: boolean } {
    const text = (this.held ?? '') + char;
    this.held = null;
    return { text, key: false, dropEsc: false };
  }

  /** The kitty event type when `body` (between `CSI` and `u`) is this key with Ctrl alone, else null. */
  private kittyEvent(body: string): number | null {
    const [keyField = '', modifierField = '', ...rest] = body.split(';');
    if (rest.length > 0 || keyField.split(':')[0] !== String(this.key.kittyCode)) {
      return null;
    }
    const [modifiers = '', event = String(PRESS)] = modifierField.split(':');
    const bits = Number(modifiers) - 1;
    const type = Number(event);
    if (!Number.isInteger(bits) || (bits & ~LOCK_BITS) !== CTRL_BIT || !Number.isInteger(type)) {
      return null;
    }
    return type;
  }
}
