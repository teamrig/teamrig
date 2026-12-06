// Windows' win32-input-mode (T6118). A ConPTY asks its terminal for this mode with CSI ?9001h as it starts, and
// `teamrig run` passes that request out with the rest of what the AI CLI's pseudo-terminal draws; Windows Terminal and
// conhost then send every key as CSI Vk;Sc;Uc;Kd;Cs;Rc _ (virtual key, scan code, the character as a UTF-16 unit, 1
// for a press and 0 for a release, modifier state, repeat count) in place of its bytes. So on Windows the overlay key
// and Esc arrive in this form, and the overlay reads them from it.

/** One key event of win32-input-mode. */
export interface Win32KeyEvent {
  /** The character the key types, as one UTF-16 unit; empty for a key that types none, such as an arrow or Ctrl. */
  readonly char: string;
  /** True for a press, false for a release. */
  readonly down: boolean;
  /** How many times the press repeats, at least 1. */
  readonly repeat: number;
}

const ESC = '\u001b';
/** The fields a win32-input-mode event may carry: Vk, Sc, Uc, Kd, Cs and Rc. */
const FIELDS = 6;
const CHAR_FIELD = 2;
const DOWN_FIELD = 3;
const REPEAT_FIELD = 5;
/** Every win32-input-mode event in a piece of input, its body caught. */
const EVENTS = new RegExp(`${ESC}\\[([0-9;]*)_`, 'gu');

/**
 * The key event `body` (the text between CSI and its final _) holds, else null. A field left out is 0, the repeat
 * count 1, as the mode's spec reads them.
 */
export function win32KeyOf(body: string): Win32KeyEvent | null {
  const fields = body.split(';');
  if (fields.length > FIELDS || !fields.every((field) => /^[0-9]*$/u.test(field))) {
    return null;
  }
  const field = (index: number, missing: number): number => {
    const value = fields[index];
    return value === undefined || value === '' ? missing : Number(value);
  };
  const unit = field(CHAR_FIELD, 0);
  if (unit > 0xff_ff) {
    return null;
  }
  return { char: unit === 0 ? '' : String.fromCharCode(unit), down: field(DOWN_FIELD, 0) === 1, repeat: Math.max(1, field(REPEAT_FIELD, 1)) };
}

/**
 * What `data` types: each win32-input-mode press as its character, repeated as often as it repeats, each release and
 * each key that types no character as nothing; the rest of `data` as it is.
 */
export function typedText(data: string): string {
  return data.replace(EVENTS, (whole: string, body: string) => {
    const event = win32KeyOf(body);
    if (event === null) {
      return whole;
    }
    return event.down ? event.char.repeat(event.repeat) : '';
  });
}
