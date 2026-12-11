import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attestationsUrl, workflowSigner } from '../adapters/connectors/github/release-attestations.ts';
import { attestedListName, KIT_RELEASE_REF, sigstoreVerifier } from '../kit/kit-attestation.ts';
import type { AttestedList } from '../kit/kit-sigstore.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { kitReleaseAttestations, KIT_RELEASE_WORKFLOW } from './release-attestations.ts';

const SHA = 'c'.repeat(64);
const FIXTURE = join(import.meta.dirname, '..', 'kit', 'testdata', 'teamrig-v0.550.0.sigstore.json');
const SIGNER = workflowSigner('teamrig/teamrig', KIT_RELEASE_WORKFLOW, KIT_RELEASE_REF);

describe('kitReleaseAttestations', () => {
  it("reads teamrig's release repository, held to its release workflow on main", async () => {
    const http = new FakeHttp().answers('GET', attestationsUrl('teamrig/teamrig', SHA), 200, JSON.stringify({ attestations: [{ bundle: { a: 1 } }] }));
    assert.deepEqual(await kitReleaseAttestations(http).bundlesOf(SHA), { kind: 'served', bundles: [{ a: 1 }], signer: SIGNER });
  });

  it("verifies a real release's bundle under that signer with the pinned trusted root, and refuses it for another list", async () => {
    const bundle: unknown = JSON.parse(await readFile(FIXTURE, 'utf8'));
    const list: AttestedList = { name: attestedListName('0.550.0'), sha256: '7e808a7ed6af83fe7a701091e190c187169147a0ad87b7ad0747d8f00f67b520' };
    assert.deepEqual(await sigstoreVerifier()(bundle, SIGNER, list), { kind: 'verified', sha256: list.sha256 });
    assert.equal((await sigstoreVerifier()(bundle, SIGNER, { ...list, name: attestedListName('0.551.0') })).kind, 'failed');
  });
});
