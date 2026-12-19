import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import type { FileBytes } from '../core/file-bytes.ts';
import { TimeZone } from '../core/zone.ts';
import { PROOF_DOMAIN } from '../owner-proof/challenge-shape.ts';
import type { OwnerProofRecord } from '../owner-proof/record.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { textFileBytes } from '../testing/text-file-bytes.ts';
import type { DelegationRules, Grant } from './log.ts';
import { DelegationLog, sha256Of, type GrantCheck } from './store.ts';

const LOG = '/team/state/delegations.jsonl';
const DOC = '/team/conditions.md';
const RULES: DelegationRules = { ownerGates: ['destructive data operations'], securityGates: [], ownerSource: 'owner', delegateOf: (to) => (to === 'lead' ? 'captain' : undefined), zone: TimeZone.UTC };
const NOW = new Date('2026-11-15T10:00:00Z');
const PASS: GrantCheck = async () => undefined;

function setup(): { files: MemoryFiles; log: DelegationLog } {
  const files = new MemoryFiles();
  return { files, log: new DelegationLog({ files, fileBytes: textFileBytes(files), mutex: new InlineMutex() }, LOG) };
}

function grant(sha256: string): Grant {
  return { kind: 'grant', class: 'rebuildable-data', gate: 'destructive data operations', to: 'lead', conditions: DOC, sha256, until: '2026-12-31', evidence: ['parity'], trialUses: 3, vetoHours: 24, by: 'owner', at: '2026-11-15T09:00:00.000Z' };
}

describe('DelegationLog', () => {
  it('appends a whole versioned line, after a newline a hand edit left out', async () => {
    const { files, log } = setup();
    await files.write(LOG, '{"hand":1}');
    await log.append(grant('a'.repeat(64)), () => undefined);
    assert.equal(await files.read(LOG), `{"hand":1}\n${JSON.stringify({ v: 1, ...grant('a'.repeat(64)) })}\n`);
  });

  it("writes a grant the owner's key signed in format 2, the one format that takes its proof (T7417)", async () => {
    const { files, log } = setup();
    const ownerProof: OwnerProofRecord = {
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
        issuedAt: '2026-11-15T08:59:00.000Z',
        expires: '2026-11-15T09:09:00.000Z',
      },
      signature: 'AAEC',
    };
    const signed: Grant = { ...grant('a'.repeat(64)), ownerProof };
    await log.append(signed, () => undefined);
    assert.equal(await files.read(LOG), `${JSON.stringify({ v: 2, ...signed })}\n`);
    assert.equal((await log.read(RULES, NOW, PASS)).suspended, undefined, 'the line it wrote reads back');
  });

  it('writes nothing when the check on the current log throws', async () => {
    const { files, log } = setup();
    await assert.rejects(
      log.append(grant('a'.repeat(64)), () => {
        throw new Error('no');
      }),
      /no/,
    );
    assert.equal(await files.read(LOG), undefined);
  });

  it('reads a grant active while its doc is unchanged, and changed once the doc is edited', async () => {
    const { files, log } = setup();
    await files.write(DOC, 'rebuildable data only\n');
    const pinned = await sha256Of(textFileBytes(files), DOC);
    assert.equal(pinned, createHash('sha256').update('rebuildable data only\n').digest('hex'));
    await log.append(grant(pinned ?? ''), () => undefined);
    assert.equal((await log.read(RULES, NOW, PASS)).classes[0]?.status, 'active');
    await files.write(DOC, 'rebuildable data and more\n');
    assert.equal((await log.read(RULES, NOW, PASS)).classes[0]?.status, 'changed');
  });

  it("marks an active grant invalid for the reason its read-time check gives, so no read can skip the owner's proof (T7417)", async () => {
    const { files, log } = setup();
    await files.write(DOC, 'rebuildable data only\n');
    await log.append(grant((await sha256Of(textFileBytes(files), DOC)) ?? ''), () => undefined);
    const asked: string[] = [];
    const refuse: GrantCheck = async (checked) => {
      asked.push(checked.class);
      return 'it carries no owner proof: the owner grants it again';
    };
    const entry = (await log.read(RULES, NOW, refuse)).classes[0];
    assert.equal(entry?.status, 'invalid');
    assert.equal(entry?.reason, 'it carries no owner proof: the owner grants it again');
    assert.deepEqual(asked, ['rebuildable-data']);
  });

  it('asks the check of no grant the doc hash already set aside, so a changed grant keeps its own reason (T7417)', async () => {
    const { files, log } = setup();
    await files.write(DOC, 'rebuildable data only\n');
    await log.append(grant((await sha256Of(textFileBytes(files), DOC)) ?? ''), () => undefined);
    await files.write(DOC, 'rebuildable data and more\n');
    const asked: string[] = [];
    const entry = (
      await log.read(RULES, NOW, async (checked) => {
        asked.push(checked.class);
        return 'refused';
      })
    ).classes[0];
    assert.equal(entry?.status, 'changed');
    assert.equal(entry?.reason, 'the conditions doc changed since the grant');
    assert.deepEqual(asked, []);
  });

  it('suspends a log naming a share or device doc, and opens no file to hash it (security T2898 F1)', async () => {
    for (const conditions of ['\\\\host\\share\\x.md', '//host/share/x.md', '\\\\.\\pipe\\p']) {
      const files = new MemoryFiles();
      const opened: string[] = [];
      const bytes = textFileBytes(files);
      const recording: FileBytes = {
        ...bytes,
        read: async (path) => {
          opened.push(path);
          return bytes.read(path);
        },
      };
      const log = new DelegationLog({ files, fileBytes: recording, mutex: new InlineMutex() }, LOG);
      await files.write(LOG, `${JSON.stringify({ v: 1, ...grant('a'.repeat(64)), conditions })}\n`);
      const fold = await log.read(RULES, NOW, PASS);
      assert.equal(fold.suspended, 'line 1: grant of rebuildable-data with a conditions path that is not a local absolute path', conditions);
      assert.deepEqual(opened, [], conditions);
    }
  });
});
