import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isWireValue, labelledMac, sameMac } from './wire-mac.ts';

const KEY = 'k'.repeat(43);
const NONCE = 'n'.repeat(43);
const LABEL = 'a request\n';

describe('labelledMac', () => {
  it('is the same for the same bytes, as text or bytes', () => {
    assert.equal(labelledMac(KEY, LABEL, NONCE, 'body'), labelledMac(KEY, LABEL, NONCE, Buffer.from('body', 'utf8')));
  });

  it('changes with the key, the label, the nonce and the bytes', () => {
    const macs = [
      labelledMac(KEY, LABEL, NONCE, 'body'),
      labelledMac('o'.repeat(43), LABEL, NONCE, 'body'),
      labelledMac(KEY, 'an answer\n', NONCE, 'body'),
      labelledMac(KEY, LABEL, 'm'.repeat(43), 'body'),
      labelledMac(KEY, LABEL, NONCE, 'body '),
    ];
    assert.equal(new Set(macs).size, macs.length);
  });

  it('has the shape the wire carries', () => {
    assert.equal(isWireValue(labelledMac(KEY, LABEL, NONCE, '')), true);
  });
});

describe('isWireValue', () => {
  it('refuses nothing at all, a value too short or too long, and one with a character base64url has not', () => {
    for (const value of [undefined, '', 'a'.repeat(15), 'a'.repeat(129), `${'a'.repeat(20)}=`, `${'a'.repeat(20)}\n`]) {
      assert.equal(isWireValue(value), false, JSON.stringify(value));
    }
  });
});

describe('sameMac', () => {
  it('takes the equal value alone, whatever the length of the other', () => {
    const mac = labelledMac(KEY, LABEL, NONCE, 'body');
    assert.equal(sameMac(mac, mac), true);
    assert.equal(sameMac('', mac), false);
    assert.equal(sameMac(`${mac}a`, mac), false);
  });
});
