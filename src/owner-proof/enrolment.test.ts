import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import { enrolmentRecorded, ENROLMENT_RECORD_VERSION, type EnrolmentDeps } from './enrolment.ts';
import type { PinnedKey } from './pin.ts';

const PATH = '/kit/teams/app/state/owner-proof-enrolment.json';
const AT = Date.parse('2030-01-08T10:00:00.000Z');
const pin: PinnedKey = { keyId: 'key-1', algorithm: 'ed25519', publicKeyPem: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA\n-----END PUBLIC KEY-----' };
const other: PinnedKey = { ...pin, keyId: 'key-2' };

function deps(files: MemoryFiles): EnrolmentDeps {
  return { files, path: PATH, now: () => AT };
}

describe('enrolmentRecorded', () => {
  it('is false and writes nothing while no key was ever pinned', async () => {
    const files = new MemoryFiles();
    assert.equal(await enrolmentRecorded(deps(files), []), false);
    assert.equal(files.get(PATH), undefined);
  });

  it('records the first pins it sees by id, algorithm and the sha256 of the PEM, never the key itself', async () => {
    const files = new MemoryFiles();
    assert.equal(await enrolmentRecorded(deps(files), [pin]), true);
    const text = files.get(PATH);
    assert.ok(text !== undefined);
    assert.deepEqual(JSON.parse(text), {
      v: ENROLMENT_RECORD_VERSION,
      firstSeen: '2030-01-08T10:00:00.000Z',
      keys: [{ keyId: 'key-1', algorithm: 'ed25519', publicKeySha256: createHash('sha256').update(pin.publicKeyPem).digest('hex') }],
    });
    assert.ok(!text.includes('BEGIN PUBLIC KEY'));
  });

  it('stays recorded once the pins are gone, so an emptied pin list is no way to turn the proof off', async () => {
    const files = new MemoryFiles();
    await enrolmentRecorded(deps(files), [pin]);
    assert.equal(await enrolmentRecorded(deps(files), []), true);
  });

  it('never rewrites the record, keeping the first pins over later ones', async () => {
    const files = new MemoryFiles();
    await enrolmentRecorded(deps(files), [pin]);
    const first = files.get(PATH);
    assert.equal(await enrolmentRecorded({ ...deps(files), now: () => AT + 60_000 }, [other]), true);
    assert.equal(files.get(PATH), first);
  });

  it('reads a damaged or empty record as enrolled (fail closed), leaving it as it is', async () => {
    for (const text of ['not json', '']) {
      const files = new MemoryFiles();
      await files.write(PATH, text);
      assert.equal(await enrolmentRecorded(deps(files), []), true, JSON.stringify(text));
      assert.equal(files.get(PATH), text);
    }
  });
});
