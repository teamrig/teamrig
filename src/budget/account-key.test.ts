import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { accountKeyOf } from './account-key.ts';

describe('accountKeyOf', () => {
  it('gives one account one key, and two accounts two', () => {
    assert.equal(accountKeyOf('work'), accountKeyOf('work'));
    assert.notEqual(accountKeyOf('work'), accountKeyOf('home'));
  });

  it('is 16 hex characters that show neither a name nor a login folder', () => {
    for (const account of ['work', join('/', 'u', '.claude')]) {
      const key = accountKeyOf(account);
      assert.match(key, /^[0-9a-f]{16}$/u);
      assert.equal(key.includes(account), false);
    }
  });

  it('is not the plain hash of the account, so it matches no hash of the same name made elsewhere', () => {
    assert.notEqual(accountKeyOf('work'), createHash('sha256').update('work').digest('hex').slice(0, 16));
  });
});
