import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isHostLabel } from './host-label.ts';

describe('isHostLabel', () => {
  it('takes lowercase letters, digits and inner hyphens up to 63 characters', () => {
    for (const label of ['acme', 'a', '0', 'acme-eu', 'a1-b2', 'x'.repeat(63)]) {
      assert.equal(isHostLabel(label), true, label);
    }
  });

  it('refuses a label that could spell another host or path, or that no host name holds', () => {
    for (const label of ['', 'Acme', '-acme', 'acme-', 'acme.evil', 'acme/x', 'acme:443', 'acme@evil', 'ac me', 'x'.repeat(64)]) {
      assert.equal(isHostLabel(label), false, label);
    }
  });
});
