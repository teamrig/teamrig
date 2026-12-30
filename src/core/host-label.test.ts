import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isHostLabel, isHostName } from './host-label.ts';

describe('isHostName', () => {
  it('takes two lowercase labels or more, the last one starting with a letter', () => {
    for (const name of ['social.example', 'a.b.social.example', '4chan.example', 'social.xn--p1ai', `${'x'.repeat(63)}.example`]) {
      assert.equal(isHostName(name), true, name);
    }
  });

  it('refuses a bare label, any part of a URL beside the host, and a name that is no host', () => {
    for (const name of ['', 'localhost', 'Social.example', 'https://social.example', 'social.example:443', 'social.example/x', '@social.example', 'social.example.', '.example', 'social..example', `${'x'.repeat(64)}.example`]) {
      assert.equal(isHostName(name), false, name);
    }
  });

  it('refuses an IP address however it is written', () => {
    for (const name of ['127.0.0.1', '10.1', '10.0.0.0x1', '0x7f.0x1', '[::1]']) {
      assert.equal(isHostName(name), false, name);
    }
  });

  it('refuses a name longer than DNS takes', () => {
    const labels = (count: number): string => `${'ab.'.repeat(count)}example`;
    assert.equal(labels(82).length, 253);
    assert.equal(isHostName(labels(82)), true);
    assert.equal(isHostName(labels(83)), false);
  });
});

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
