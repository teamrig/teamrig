import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withoutRunIds } from './run-id.ts';

describe('withoutRunIds', () => {
  it('blanks each whole run id, a log name of one too, and keeps the words around it', () => {
    assert.equal(withoutRunIds('push 20261225-132159-16400, then 20261226-091138-7.log'), 'push  , then  .log');
  });

  it('keeps a date, a part of a run id and an all-digit commit id', () => {
    for (const text of ['20261225', '20261225-132159', '20261225-1321-16400', 'head 12345678']) {
      assert.equal(withoutRunIds(text), text);
    }
  });
});
