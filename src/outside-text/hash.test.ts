import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { textHash } from '../core/text-hash.ts';
import { postOf } from '../testing/open-post-gate.ts';
import { hashOf, hunksHash, hunksLoseBytes, postHash } from './hash.ts';
import { outsideText } from './outside-text.ts';

describe('hashOf', () => {
  it('gives the hash of the held text, the same for each holder of it', () => {
    assert.equal(hashOf(outsideText('needs triage')), textHash('needs triage'));
    assert.equal(hashOf(outsideText('needs triage')), hashOf(outsideText('needs triage')));
  });
});

describe('postHash', () => {
  it('gives a post the hash of a held text that says the same, and another to other words', () => {
    assert.equal(postHash(postOf('New steps')), hashOf(outsideText('New steps')));
    assert.notEqual(postHash(postOf('New steps')), hashOf(outsideText('Steps')));
  });
});

describe('hunksHash', () => {
  const hashAt = (header: string, line: string): string => hunksHash(outsideText(`@@ ${header}\n x\n+${line}`));

  it('gives one hash to a patch moved to other lines, and another to a changed line', () => {
    assert.equal(hashAt('-1 +1,2 @@ one()', 'y'), hashAt('-40 +40,2 @@ two()', 'y'));
    assert.notEqual(hashAt('-1 +1,2 @@ one()', 'y'), hashAt('-1 +1,2 @@ one()', 'z'));
  });
});

describe('hunksLoseBytes', () => {
  const REPLACEMENT = String.fromCharCode(0xfffd);

  it('is true for a line that holds a character put where a byte was lost, and false for one only in a heading (T8325)', () => {
    assert.equal(hunksLoseBytes(outsideText(`@@ -1 +1 @@ one()\n+caf${REPLACEMENT}`)), true);
    assert.equal(hunksLoseBytes(outsideText(`@@ -1 +1 @@ caf${REPLACEMENT}\n+x`)), false);
    assert.equal(hunksLoseBytes(outsideText(`@@ -1 +1 @@ one()\n+caf${String.fromCharCode(0xe9)}`)), false);
  });
});
