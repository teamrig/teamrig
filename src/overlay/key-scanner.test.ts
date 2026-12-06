import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_OVERLAY_KEY, KeyScanner, type ScannedPart } from './key-scanner.ts';

const KEY = DEFAULT_OVERLAY_KEY.bytes;
const ESC = '\u001b';
const BEL = '\u0007';
const ST = `${ESC}\\`;
const PRESSED: ScannedPart = { kind: 'key' };
const text = (value: string): ScannedPart => ({ kind: 'text', text: value });

/** Scans each piece in turn on one scanner, answering every part. */
function scanAll(...pieces: string[]): ScannedPart[] {
  const scanner = new KeyScanner(DEFAULT_OVERLAY_KEY);
  return pieces.flatMap((piece) => scanner.scan(piece));
}

describe('DEFAULT_OVERLAY_KEY', () => {
  it('is Ctrl+], neither BEL nor ESC', () => {
    assert.deepEqual(DEFAULT_OVERLAY_KEY, { bytes: '\u001d', kittyCode: 0x5d, name: 'Ctrl+]' });
    assert.notEqual(KEY, BEL);
    assert.notEqual(KEY, ESC);
  });
});

describe('KeyScanner', () => {
  it('passes text with no key through whole', () => {
    assert.deepEqual(scanAll('hello'), [text('hello')]);
  });

  it('finds the key typed alone and between text', () => {
    assert.deepEqual(scanAll(KEY), [PRESSED]);
    assert.deepEqual(scanAll(`ab${KEY}cd`), [text('ab'), PRESSED, text('cd')]);
  });

  it('never reads BEL as the key: an OSC reply ending with BEL passes whole', () => {
    const reply = `${ESC}]11;rgb:0000/0000/0000${BEL}`;
    assert.deepEqual(scanAll(`${reply}x`), [text(`${reply}x`)]);
  });

  for (const [name, start, end] of [
    ['an OSC reply ended by BEL', `${ESC}]52;c;`, BEL],
    ['an OSC reply ended by ST', `${ESC}]52;c;`, ST],
    ['a DCS reply', `${ESC}P1$r`, ST],
    ['an APC string', `${ESC}_G`, ST],
    ['a PM string', `${ESC}^`, ST],
    ['an SOS string', `${ESC}X`, ST],
  ] as const) {
    it(`takes no key byte inside ${name}, and finds the key after it`, () => {
      const inside = `${start}a${KEY}b${end}`;
      assert.deepEqual(scanAll(`${inside}${KEY}`), [text(inside), PRESSED]);
    });
  }

  it('keeps a reply open across pieces', () => {
    assert.deepEqual(scanAll(`${ESC}]11;`, KEY, `x${BEL}`, KEY), [
      text(`${ESC}]11;`),
      text(KEY),
      text(`x${BEL}`),
      PRESSED,
    ]);
  });

  it('ends a string on ESC with another character, and reads that as a new sequence', () => {
    assert.deepEqual(scanAll(`${ESC}]0;t${ESC}[A${KEY}`), [text(`${ESC}]0;t${ESC}[A`), PRESSED]);
  });

  it('ends a string on CAN', () => {
    assert.deepEqual(scanAll(`${ESC}]0;t\u0018${KEY}`), [text(`${ESC}]0;t\u0018`), PRESSED]);
  });

  it('takes no key byte inside a CSI, and finds the key after it', () => {
    assert.deepEqual(scanAll(`${ESC}[1${KEY}A${KEY}`), [text(`${ESC}[1${KEY}A`), PRESSED]);
  });

  it('ends a CSI on CAN, and sends it on', () => {
    assert.deepEqual(scanAll(`${ESC}[1\u0018${KEY}`), [text(`${ESC}[1\u0018`), PRESSED]);
  });

  it('reads a key byte right after ESC as part of a two-character sequence', () => {
    assert.deepEqual(scanAll(`${ESC}${KEY}${KEY}`), [text(`${ESC}${KEY}`), PRESSED]);
  });

  it('reads a piece that is a lone ESC as the Esc key, so the next key is not part of a sequence', () => {
    assert.deepEqual(scanAll(ESC, KEY), [text(ESC), PRESSED]);
  });

  it('takes no key byte inside a bracketed paste, across pieces, and finds it after the paste', () => {
    assert.deepEqual(scanAll(`${ESC}[200~a${KEY}`, `b${ESC}[201~${KEY}`), [
      text(`${ESC}[200~a${KEY}`),
      text(`b${ESC}[201~`),
      PRESSED,
    ]);
  });

  it('takes no kitty form of the key inside a bracketed paste', () => {
    const paste = `${ESC}[200~${ESC}[93;5u${ESC}[201~`;
    assert.deepEqual(scanAll(paste), [text(paste)]);
  });

  for (const [name, form, pressed] of [
    ['a press', '93;5', true],
    ['a press with its event type', '93;5:1', true],
    ['a press with Caps Lock and Num Lock on', '93;197', true],
    ['a press with an alternate key', '93:125;5', true],
    ['a repeat', '93;5:2', false],
    ['a release', '93;5:3', false],
  ] as const) {
    it(`reads the key's kitty form, ${name}, and sends none of it on`, () => {
      assert.deepEqual(scanAll(`a${ESC}[${form}u`), pressed ? [text('a'), PRESSED] : [text('a')]);
    });
  }

  for (const [name, form] of [
    ['with Shift', '93;6'],
    ['without Ctrl', '93;1'],
    ['with no modifiers field', '93'],
    ['of another key', '91;5'],
    ['with a text field', '93;5;93'],
    ['with a word for its modifiers', '93;x'],
    ['with a word for its event type', '93;5:x'],
  ] as const) {
    it(`sends on a kitty form ${name}`, () => {
      assert.deepEqual(scanAll(`${ESC}[${form}u`), [text(`${ESC}[${form}u`)]);
    });
  }

  it("reads the key's win32-input-mode press as the key and drops its release, sending its Ctrl events on", () => {
    const ctrlDown = `${ESC}[17;29;0;1;8;1_`;
    const ctrlUp = `${ESC}[17;29;0;0;0;1_`;
    assert.deepEqual(scanAll(ctrlDown, `${ESC}[221;27;29;1;8;1_${ESC}[221;27;29;0;8;1_`, ctrlUp), [
      text(ctrlDown),
      PRESSED,
      text(ctrlUp),
    ]);
  });

  it('sends on win32-input-mode events of other keys, and takes none inside a bracketed paste', () => {
    assert.deepEqual(scanAll(`${ESC}[65;30;97;1;0;1_`), [text(`${ESC}[65;30;97;1;0;1_`)]);
    const paste = `${ESC}[200~${ESC}[221;27;29;1;8;1_${ESC}[201~`;
    assert.deepEqual(scanAll(paste), [text(paste)]);
  });

  it('sends on other CSI sequences whole, an arrow key among them', () => {
    assert.deepEqual(scanAll(`${ESC}[A`, `${ESC}[?1;2c`), [text(`${ESC}[A`), text(`${ESC}[?1;2c`)]);
  });

  it('sends on a CSI cut by the end of a piece, and its rest as it comes, never as the key', () => {
    assert.deepEqual(scanAll(`${ESC}[93;`, '5u'), [text(`${ESC}[93;`), text('5u')]);
    assert.deepEqual(scanAll(`${ESC}`, '[93;5u'), [text(ESC), text('[93;5u')]);
  });

  it('reads a CSI after a string terminator', () => {
    assert.deepEqual(scanAll(`${ESC}]0;t${ESC}[93;5u`), [text(`${ESC}]0;t`), PRESSED]);
  });
});
