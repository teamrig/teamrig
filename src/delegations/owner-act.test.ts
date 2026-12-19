import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PROOF_DOMAIN } from '../owner-proof/challenge-shape.ts';
import type { Grant } from './log.ts';
import { grantAct, grantSha256 } from './owner-act.ts';

const GRANT: Grant = {
  kind: 'grant',
  class: 'rebuildable-data',
  gate: 'destructive data operations',
  to: 'lead',
  conditions: '/team/conditions/rebuildable-data.md',
  sha256: 'a'.repeat(64),
  until: '2026-12-31',
  evidence: ['archive', 'dry-run', 'parity'],
  trialUses: 3,
  vetoHours: 24,
  by: 'owner',
  at: '2026-11-14T22:00:00.000Z',
};

describe('grantSha256', () => {
  it('changes with every field of the grant, so a proof made for one grant holds for no other', () => {
    const changed: readonly Partial<Grant>[] = [
      { class: 'scores' },
      { gate: 'product decisions' },
      { to: 'mate' },
      { conditions: '/team/conditions/other.md' },
      { sha256: 'b'.repeat(64) },
      { until: '2026-12-30' },
      { evidence: ['archive', 'dry-run'] },
      { trialUses: 0 },
      { vetoHours: 12 },
      { by: 'someone' },
      { at: '2026-11-14T22:00:01.000Z' },
    ];
    const digests = new Set([grantSha256(GRANT), ...changed.map((fields) => grantSha256({ ...GRANT, ...fields }))]);
    assert.equal(digests.size, changed.length + 1);
  });

  it('leaves out the proof that signs it', () => {
    const challenge = { domain: PROOF_DOMAIN, keyId: 'k', hostId: 'h', team: '/team', act: [], commit: null, cardDigest: null, nonce: 'c'.repeat(64), issuedAt: '2026-11-14T21:59:00.000Z', expires: '2026-11-14T22:09:00.000Z' } as const;
    const ownerProof = { actId: '01234567-89ab-cdef-0123-456789abcdef', challenge, signature: 'AAEC' };
    assert.equal(grantSha256({ ...GRANT, ownerProof }), grantSha256(GRANT));
  });
});

describe('grantAct', () => {
  it('names the class, delegate, last day and whole grant for the owner to read, and no commit or card', () => {
    assert.deepEqual(grantAct('/team', GRANT), {
      team: '/team',
      act: ['delegation', 'grant', 'rebuildable-data', '--to', 'lead', '--until', '2026-12-31', '--sha256', grantSha256(GRANT)],
      commit: null,
      cardDigest: null,
    });
  });
});
