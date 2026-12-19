import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TimeZone } from '../core/zone.ts';
import { PROOF_DOMAIN } from '../owner-proof/challenge-shape.ts';
import type { OwnerProofRecord } from '../owner-proof/record.ts';
import { fieldPaths } from '../testing/field-paths.ts';
import { activeDelegations, foldDelegations, latestUntil, markChanged, markInvalid, parseDelegationLine, recordFormat, type DelegationRules, type Grant } from './log.ts';

const SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);
const DOC = '/team/conditions/rebuildable-data.md';

const RULES: DelegationRules = {
  ownerGates: ['destructive data operations', 'permissions', 'budget'],
  securityGates: ['permissions'],
  ownerSource: 'owner',
  delegateOf: (to) => (to === 'lead' ? 'captain' : to === 'mate' ? 'mate' : undefined),
  zone: TimeZone.UTC,
};

const NOW = new Date('2026-11-15T10:00:00Z');

function grant(fields: Partial<Grant> = {}): Grant {
  return {
    kind: 'grant',
    class: 'rebuildable-data',
    gate: 'destructive data operations',
    to: 'lead',
    conditions: DOC,
    sha256: SHA,
    until: '2026-12-31',
    evidence: ['archive', 'dry-run', 'parity'],
    trialUses: 3,
    vetoHours: 24,
    by: 'owner',
    at: '2026-11-14T22:00:00.000Z',
    ...fields,
  };
}

const PROOF: OwnerProofRecord = {
  actId: '01234567-89ab-cdef-0123-456789abcdef',
  challenge: {
    domain: PROOF_DOMAIN,
    keyId: 'teamrig-owner',
    hostId: 'host-1',
    team: '/team',
    act: ['delegation', 'grant', 'rebuildable-data'],
    commit: null,
    cardDigest: null,
    nonce: 'c'.repeat(64),
    issuedAt: '2026-11-14T21:59:00.000Z',
    expires: '2026-11-14T22:09:00.000Z',
  },
  signature: 'AAEC',
};

const line = (record: object): string => JSON.stringify({ v: 1, ...record });
const proved = (record: object): string => JSON.stringify({ v: 2, ...record });
const log = (...records: object[]): string => records.map(line).join('\n') + '\n';

describe('parseDelegationLine', () => {
  it('reads back a grant and a revoke as written', () => {
    assert.deepEqual(parseDelegationLine(line(grant())), grant());
    const revoke = { kind: 'revoke', class: 'rebuildable-data', by: 'owner', at: '2026-11-15T08:00:00.000Z', note: 'enough' } as const;
    assert.deepEqual(parseDelegationLine(line(revoke)), revoke);
  });

  it('refuses a line the command never writes, saying why', () => {
    assert.equal(parseDelegationLine('{'), 'not JSON');
    assert.equal(parseDelegationLine('[]'), 'not a JSON object');
    assert.equal(parseDelegationLine(JSON.stringify({ ...grant(), v: 3 })), 'format 3, not 1 or 2');
    assert.equal(parseDelegationLine(line({ ...grant(), kind: 'use' })), 'unknown kind "use"');
    assert.equal(parseDelegationLine(line({ ...grant(), extra: true })), 'unknown field "extra"');
    assert.equal(parseDelegationLine(line(grant({ class: 'Bad Name' }))), 'grant with no valid class');
    assert.equal(parseDelegationLine(line(grant({ sha256: 'short' }))), 'grant of rebuildable-data with no sha256 of its conditions doc');
    assert.equal(parseDelegationLine(line(grant({ until: '31.12.2026' }))), 'grant of rebuildable-data with no until day');
    assert.equal(parseDelegationLine(line(grant({ evidence: [] }))), 'grant of rebuildable-data with no evidence names');
    assert.equal(parseDelegationLine(line(grant({ evidence: ['archive', '../Proof\u001b[2J'] }))), 'grant of rebuildable-data with no evidence names');
    assert.equal(parseDelegationLine(line(grant({ trialUses: -1 }))), 'grant of rebuildable-data with a bad trialUses');
    assert.equal(parseDelegationLine(line(grant({ vetoHours: 0 }))), 'grant of rebuildable-data with a bad vetoHours');
  });

  it('refuses a grant whose conditions doc is on a share, a device or relative (security T2898 F1)', () => {
    for (const conditions of ['\\\\host\\share\\x.md', '//host/share/x.md', '\\\\?\\UNC\\host\\share\\x.md', '\\\\.\\pipe\\p', 'conditions.md']) {
      assert.equal(parseDelegationLine(line(grant({ conditions }))), 'grant of rebuildable-data with a conditions path that is not a local absolute path', conditions);
    }
    assert.deepEqual(parseDelegationLine(line(grant({ conditions: 'C:\\team\\conditions.md' }))), grant({ conditions: 'C:\\team\\conditions.md' }));
  });

  it('reads back a grant the owner key signed, in format 2 only (T7417)', () => {
    assert.deepEqual(parseDelegationLine(proved(grant({ ownerProof: PROOF }))), grant({ ownerProof: PROOF }));
  });

  it('refuses a format 2 line with no proof or a damaged one, a format 1 grant carrying a proof, and a format 2 revoke', () => {
    assert.equal(parseDelegationLine(proved(grant())), 'grant of rebuildable-data: ownerProof is not an object');
    assert.equal(parseDelegationLine(proved(grant({ ownerProof: { ...PROOF, signature: '' } }))), 'grant of rebuildable-data: ownerProof has no base64 signature');
    assert.equal(parseDelegationLine(proved({ ...grant({ ownerProof: PROOF }), extra: true })), 'unknown field "extra"');
    assert.equal(parseDelegationLine(line(grant({ ownerProof: PROOF }))), 'unknown field "ownerProof"');
    assert.equal(parseDelegationLine(proved({ kind: 'revoke', class: 'rebuildable-data', by: 'owner', at: '2026-11-15T08:00:00.000Z' })), 'a revoke in format 2, which only a signed grant takes');
  });
});

describe('recordFormat', () => {
  it('writes a grant carrying a proof in format 2, and every other record in format 1', () => {
    assert.equal(recordFormat(grant({ ownerProof: PROOF })), 2);
    assert.equal(recordFormat(grant()), 1);
    assert.equal(recordFormat({ kind: 'revoke', class: 'rebuildable-data', by: 'owner', at: '2026-11-15T08:00:00.000Z' }), 1);
  });
});

describe('DELEGATION_FORMAT', () => {
  it('pins the fields of format 1: a new field is a new format, which an older teamrig reads as a suspended log', () => {
    const revoke = { v: 1, kind: 'revoke', class: 'c', by: 'owner', at: 'x', note: 'n' };
    assert.deepEqual(fieldPaths({ v: 1, ...grant() }), ['at', 'by', 'class', 'conditions', 'evidence[]', 'gate', 'kind', 'sha256', 'to', 'trialUses', 'until', 'v', 'vetoHours']);
    assert.deepEqual(fieldPaths(revoke), ['at', 'by', 'class', 'kind', 'note', 'v']);
  });

  it('pins the fields of format 2: format 1 and the owner proof (T7417)', () => {
    const challenge = ['act[]', 'cardDigest', 'commit', 'domain', 'expires', 'hostId', 'issuedAt', 'keyId', 'nonce', 'team'].map((field) => `ownerProof.challenge.${field}`);
    const expected = ['at', 'by', 'class', 'conditions', 'evidence[]', 'gate', 'kind', 'ownerProof.actId', ...challenge, 'ownerProof.signature', 'sha256', 'to', 'trialUses', 'until', 'v', 'vetoHours'];
    assert.deepEqual(fieldPaths({ v: 2, ...grant({ ownerProof: PROOF }) }), expected);
  });
});

describe('foldDelegations', () => {
  it('holds a valid grant active until its last day, and lapsed after it', () => {
    const text = log(grant({ until: '2026-11-20' }));
    assert.deepEqual(foldDelegations(text, RULES, NOW).classes.map(({ status, delegate }) => ({ status, delegate })), [{ status: 'active', delegate: 'captain' }]);
    const after = foldDelegations(text, RULES, new Date('2026-11-21T00:00:00Z'));
    assert.deepEqual(after.classes.map(({ status, reason }) => ({ status, reason })), [{ status: 'lapsed', reason: 'lapsed after 2026-11-20' }]);
    assert.deepEqual(activeDelegations(after), []);
  });

  it('reads the until day on the team clock', () => {
    const zone = TimeZone.of('Asia/Jerusalem');
    assert.ok(zone !== undefined);
    // 23:30 UTC on the 20th is already the 21st in Jerusalem, so the grant has lapsed there.
    const late = new Date('2026-11-20T23:30:00Z');
    assert.equal(foldDelegations(log(grant({ until: '2026-11-20' })), { ...RULES, zone }, late).classes[0]?.status, 'lapsed');
    assert.equal(foldDelegations(log(grant({ until: '2026-11-20' })), RULES, late).classes[0]?.status, 'active');
  });

  it('re-checks every grant on read and holds one that fails a check invalid (security C2)', () => {
    const cases: readonly [Partial<Grant>, string][] = [
      [{ gate: 'product decisions' }, 'gate "product decisions" is not one of ownerGates'],
      [{ gate: 'permissions' }, 'gate "permissions" is never delegated'],
      [{ gate: 'budget' }, 'gate "budget" is never delegated'],
      [{ by: 'teamrig' }, 'written by "teamrig", not the owner source "owner"'],
      [{ until: '2026-11-13' }, 'until 2026-11-13 is before the day it was granted'],
      [{ until: '2027-02-13' }, 'until 2027-02-13 is more than 90 days after the grant'],
      [{ to: 'stranger' }, '"stranger" leads no session of this team'],
    ];
    for (const [fields, reason] of cases) {
      const fold = foldDelegations(log(grant(fields)), RULES, NOW);
      assert.deepEqual(fold.classes.map((entry) => [entry.status, entry.reason]), [['invalid', reason]], reason);
      assert.deepEqual(activeDelegations(fold), []);
    }
  });

  it('never delegates permissions or budget in any spelling, nor a security gate (security F3)', () => {
    const rules: DelegationRules = { ...RULES, ownerGates: [' Permissions', 'BUDGET', 'money', 'destructive data operations'], securityGates: ['Money '] };
    for (const gate of [' Permissions', 'BUDGET', 'money']) {
      assert.deepEqual(foldDelegations(log(grant({ gate })), rules, NOW).classes.map((entry) => [entry.status, entry.reason]), [['invalid', `gate "${gate}" is never delegated`]], gate);
    }
    assert.equal(foldDelegations(log(grant()), rules, NOW).classes[0]?.status, 'active');
  });

  it('holds a grant dated ahead of now invalid, past a few minutes of clock drift (security F2)', () => {
    const ahead = foldDelegations(log(grant({ at: '2027-11-15T10:00:00.000Z', until: '2027-12-15' })), RULES, NOW);
    assert.deepEqual(ahead.classes.map((entry) => [entry.status, entry.reason]), [['invalid', 'granted at 2027-11-15T10:00:00.000Z, later than now']]);
    assert.deepEqual(activeDelegations(ahead), []);
    const drift = foldDelegations(log(grant({ at: '2026-11-15T10:04:00.000Z' })), RULES, NOW);
    assert.equal(drift.classes[0]?.status, 'active');
  });

  it('allows a grant up to exactly 90 days', () => {
    const at = new Date('2026-11-14T22:00:00.000Z');
    assert.equal(latestUntil(at, TimeZone.UTC), '2027-02-12');
    assert.equal(foldDelegations(log(grant({ until: '2027-02-12' })), RULES, NOW).classes[0]?.status, 'active');
  });

  it('ends a grant at its revoke, and a later grant renews the class', () => {
    const revoke = { kind: 'revoke', class: 'rebuildable-data', by: 'owner', at: '2026-11-15T08:00:00.000Z', note: 'pause' };
    const revoked = foldDelegations(log(grant(), revoke), RULES, NOW);
    assert.deepEqual(revoked.classes.map((entry) => [entry.status, entry.reason]), [['revoked', 'revoked 2026-11-15T08:00:00.000Z: pause']]);
    const again = foldDelegations(log(grant(), revoke, grant({ at: '2026-11-15T09:00:00.000Z', to: 'mate' })), RULES, NOW);
    assert.deepEqual(again.classes.map((entry) => [entry.status, entry.delegate]), [['active', 'mate']]);
  });

  it('suspends every delegation on a damaged, unknown or out-of-order line, so a hand edit never widens a grant', () => {
    const other = grant({ class: 'scores', at: '2026-11-14T23:00:00.000Z' });
    const cases: readonly [string, string][] = [
      [`${line(grant())}\n{torn\n${line(other)}\n`, 'line 2: not JSON'],
      [log(grant(), { ...other, extra: 1 }), 'line 2: unknown field "extra"'],
      [log(other, grant()), 'line 2: written before the line above it'],
      [log({ kind: 'revoke', class: 'scores', by: 'owner', at: '2026-11-14T21:00:00.000Z' }), 'line 1: a revoke of scores, which was never granted'],
    ];
    for (const [text, reason] of cases) {
      const fold = foldDelegations(text, RULES, NOW);
      assert.equal(fold.suspended, reason);
      assert.deepEqual(activeDelegations(fold), [], reason);
    }
  });

  it('reads an empty or missing log as no delegation', () => {
    assert.deepEqual(foldDelegations('', RULES, NOW), { suspended: undefined, classes: [] });
  });
});

describe('markChanged', () => {
  const fold = foldDelegations(log(grant()), RULES, NOW);

  it('keeps a grant active while its conditions doc hashes as pinned', () => {
    assert.equal(activeDelegations(markChanged(fold, new Map([[DOC, SHA]]))).length, 1);
  });

  it('suspends a grant whose doc changed or is gone', () => {
    assert.deepEqual(markChanged(fold, new Map([[DOC, OTHER_SHA]])).classes.map((entry) => [entry.status, entry.reason]), [['changed', 'the conditions doc changed since the grant']]);
    assert.deepEqual(markChanged(fold, new Map([[DOC, null]])).classes.map((entry) => [entry.status, entry.reason]), [['changed', `no conditions doc at ${DOC}`]]);
  });
});

describe('markInvalid', () => {
  const scores = grant({ class: 'scores', at: '2026-11-14T23:00:00.000Z' });

  it('holds an active grant whose class has a problem invalid for it, and leaves the others as they stand', () => {
    const fold = markInvalid(foldDelegations(log(grant(), scores), RULES, NOW), new Map([['scores', 'carries no owner proof']]));
    assert.deepEqual(fold.classes.map((entry) => [entry.class, entry.status, entry.reason]), [
      ['rebuildable-data', 'active', undefined],
      ['scores', 'invalid', 'carries no owner proof'],
    ]);
  });

  it('keeps the reason of a grant that is already not active', () => {
    const revoke = { kind: 'revoke', class: 'rebuildable-data', by: 'owner', at: '2026-11-15T08:00:00.000Z' };
    const fold = markInvalid(foldDelegations(log(grant(), revoke), RULES, NOW), new Map([['rebuildable-data', 'carries no owner proof']]));
    assert.deepEqual(fold.classes.map((entry) => [entry.status, entry.reason]), [['revoked', 'revoked 2026-11-15T08:00:00.000Z']]);
  });

  it('folds a signed grant like any other: the proof is checked by the store', () => {
    const fold = foldDelegations(`${proved(grant({ ownerProof: PROOF }))}\n`, RULES, NOW);
    assert.deepEqual(activeDelegations(fold).map((entry) => entry.grant.ownerProof), [PROOF]);
  });
});
