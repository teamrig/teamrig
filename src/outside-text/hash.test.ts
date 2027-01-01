import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { textHash } from '../core/text-hash.ts';
import { hashOf, heldKeysOf, hunksHash, postHash } from './hash.ts';
import { postOf } from '../testing/open-post-gate.ts';
import type { OfferSites } from './offers.ts';
import { outsideText } from './outside-text.ts';
import { heldKeys } from './withheld-names.ts';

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

describe('heldKeysOf', () => {
  const SITES: OfferSites = { readers: new Map(), shorthandHosts: new Map() };

  it('gives the keys of every name the flags of an offer hold, each once, and none of a flag that names nothing to pass on', () => {
    const links = { kind: 'link' as const, says: 'links', names: [outsideText('evil.example'), outsideText('evil.example')] };
    const packages = { kind: 'package' as const, says: 'a package', names: [outsideText('evil-kit')] };
    const unseen = { kind: 'unseen' as const, says: 'not drawn', names: [outsideText('evil.example')] };
    const piped = { kind: 'piped-download' as const, says: 'a download', names: [outsideText('evil.example')] };
    assert.deepEqual(heldKeysOf([links, packages, unseen, piped], SITES), [...heldKeys('link', ['evil.example'], SITES), ...heldKeys('package', ['evil-kit'], SITES)]);
    assert.deepEqual(heldKeysOf([unseen, piped], SITES), []);
  });
});
