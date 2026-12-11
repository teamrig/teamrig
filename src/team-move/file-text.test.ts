import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { textOfBytes } from './file-text.ts';

describe('textOfBytes', () => {
  it('reads valid UTF-8 as its text', () => {
    assert.equal(textOfBytes(Buffer.from('héllo\nwörld\n', 'utf8')), 'héllo\nwörld\n');
  });

  it('keeps a leading byte order mark, so the text writes back byte for byte', () => {
    const bytes = Uint8Array.from([0xef, 0xbb, 0xbf, 0x61]);
    const text = textOfBytes(bytes);
    assert.equal(text, '\ufeffa');
    assert.deepEqual(Uint8Array.from(Buffer.from(text ?? '', 'utf8')), bytes);
  });

  it('carries bytes that are no valid UTF-8 as bytes, never as replaced text', () => {
    assert.equal(textOfBytes(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), undefined);
  });

  it('carries bytes holding a NUL as bytes, even when they are valid UTF-8', () => {
    assert.equal(textOfBytes(Uint8Array.from([0x61, 0x00, 0x62])), undefined);
  });

  it('reads an empty file as empty text', () => {
    assert.equal(textOfBytes(new Uint8Array()), '');
  });
});
