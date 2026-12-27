import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { textHash } from '../core/text-hash.ts';
import { hashOf } from './hash.ts';
import { outsideText } from './outside-text.ts';

describe('hashOf', () => {
  it('gives the hash of the held text, the same for each holder of it', () => {
    assert.equal(hashOf(outsideText('needs triage')), textHash('needs triage'));
    assert.equal(hashOf(outsideText('needs triage')), hashOf(outsideText('needs triage')));
  });
});
