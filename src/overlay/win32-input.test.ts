import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { typedText, win32KeyOf } from './win32-input.ts';

const ESC = '\u001b';
/** Ctrl+] as Windows Terminal sends it in win32-input-mode: Ctrl down, ] down and up (its character GS), Ctrl up. */
const CTRL_BRACKET = `${ESC}[17;29;0;1;8;1_${ESC}[221;27;29;1;8;1_${ESC}[221;27;29;0;8;1_${ESC}[17;29;0;0;0;1_`;

describe('win32KeyOf', () => {
  it('reads a press and a release, the character as its UTF-16 unit', () => {
    assert.deepEqual(win32KeyOf('221;27;29;1;8;1'), { char: String.fromCharCode(29), down: true, repeat: 1 });
    assert.deepEqual(win32KeyOf('65;30;97;0;0;1'), { char: 'a', down: false, repeat: 1 });
  });

  it('reads a key that types nothing, and fills fields left out as the mode does', () => {
    assert.deepEqual(win32KeyOf('17;29;0;1;8;1'), { char: '', down: true, repeat: 1 });
    assert.deepEqual(win32KeyOf(''), { char: '', down: false, repeat: 1 });
    assert.deepEqual(win32KeyOf(';;27;1'), { char: ESC, down: true, repeat: 1 });
    assert.deepEqual(win32KeyOf('65;30;97;1;0;3'), { char: 'a', down: true, repeat: 3 });
  });

  it('gives null for a body of no win32 key event', () => {
    for (const body of ['1;2;3;4;5;6;7', '65;x;97;1', '?1;2', '0;0;65536;1']) {
      assert.equal(win32KeyOf(body), null, body);
    }
  });
});

describe('typedText', () => {
  it('reads each press as its character and drops releases and keys that type nothing', () => {
    assert.equal(typedText(CTRL_BRACKET), String.fromCharCode(29));
    assert.equal(typedText(`${ESC}[27;1;27;1;0;1_${ESC}[27;1;27;0;0;1_`), ESC);
    assert.equal(typedText(`${ESC}[85;22;117;1;0;2_`), 'uu');
  });

  it('leaves text and other sequences as they are', () => {
    assert.equal(typedText(`u${ESC}[A${ESC}[1;2;3;4;5;6;7_`), `u${ESC}[A${ESC}[1;2;3;4;5;6;7_`);
  });
});
