import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_OVERLAY_KEY } from './key-scanner.ts';
import { namedOverlayKey, overlayKeyOf } from './key-name.ts';

const NAMES_READ = 'expected Ctrl+ with a letter, \\ or ], such as Ctrl+]';

describe('overlayKeyOf', () => {
  it('reads Ctrl+] as the default key, in any case and spacing', () => {
    assert.deepEqual(overlayKeyOf('Ctrl+]'), { kind: 'key', key: DEFAULT_OVERLAY_KEY });
    assert.deepEqual(overlayKeyOf(' ctrl+] '), { kind: 'key', key: DEFAULT_OVERLAY_KEY });
  });

  it('reads a Ctrl letter and Ctrl+\\ into the byte a terminal sends and the kitty code of the unshifted key', () => {
    assert.deepEqual(overlayKeyOf('ctrl+o'), { kind: 'key', key: { bytes: String.fromCharCode(0x0f), kittyCode: 0x6f, name: 'Ctrl+O' } });
    assert.deepEqual(overlayKeyOf('Ctrl+\\'), { kind: 'key', key: { bytes: String.fromCharCode(0x1c), kittyCode: 0x5c, name: 'Ctrl+\\' } });
  });

  it('refuses a key whose byte another key or a terminal reply also sends', () => {
    assert.deepEqual(overlayKeyOf('Ctrl+G'), { kind: 'refused', why: "Ctrl+G cannot be the overlay key: it is BEL, which ends a terminal's OSC replies" });
    for (const name of ['Ctrl+H', 'Ctrl+I', 'Ctrl+J', 'Ctrl+M']) {
      assert.equal(overlayKeyOf(name).kind, 'refused', name);
    }
  });

  it('refuses a key the AI CLI or the terminal needs: interrupt, end of input, suspend and flow control', () => {
    assert.deepEqual(overlayKeyOf('Ctrl+C'), { kind: 'refused', why: 'Ctrl+C cannot be the overlay key: the AI CLI needs it to interrupt' });
    for (const name of ['ctrl+d', 'Ctrl+Z', 'Ctrl+S', 'Ctrl+Q']) {
      assert.equal(overlayKeyOf(name).kind, 'refused', name);
    }
  });

  it('refuses a name that is not Ctrl with a letter, \\ or ]', () => {
    for (const name of ['Ctrl+[', 'Alt+x', 'F12', 'Ctrl+1', 'Ctrl+ab', '']) {
      assert.deepEqual(overlayKeyOf(name), { kind: 'refused', why: NAMES_READ }, name);
    }
  });
});

describe('namedOverlayKey', () => {
  it('reads a named key, and the default key for a name overlayKeyOf refuses', () => {
    assert.deepEqual(namedOverlayKey('Ctrl+O'), { bytes: String.fromCharCode(0x0f), kittyCode: 0x6f, name: 'Ctrl+O' });
    assert.deepEqual(namedOverlayKey('Ctrl+M'), DEFAULT_OVERLAY_KEY);
    assert.deepEqual(namedOverlayKey('F12'), DEFAULT_OVERLAY_KEY);
  });
});
