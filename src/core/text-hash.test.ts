import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { textHash } from './text-hash.ts';

describe('textHash', () => {
  it('is the sha256 of the text as UTF-8, in hex', () => {
    assert.equal(textHash(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    assert.equal(textHash('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('tells an edit of one character apart', () => {
    assert.notEqual(textHash('שלום'), textHash('שלום '));
  });
});
