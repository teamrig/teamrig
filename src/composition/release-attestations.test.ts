import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { attestationsUrl, repositorySlugOf, workflowSigner } from '../adapters/connectors/github/release-attestations.ts';
import { attestedListName, KIT_RELEASE_REF, sigstoreVerifier } from '../kit/kit-attestation.ts';
import { KIT_RELEASE_REPO } from '../kit/kit-release.ts';
import type { AttestedList } from '../kit/kit-sigstore.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { KIT_RELEASE_NAMES, KIT_RELEASE_REPOSITORY_ID, kitReleaseAttestations, KIT_RELEASE_WORKFLOW } from './release-attestations.ts';

const SHA = 'c'.repeat(64);
const FIXTURE = join(import.meta.dirname, '..', 'kit', 'testdata', 'teamrig-v0.550.0.sigstore.json');
const RELEASE = { repositoryId: KIT_RELEASE_REPOSITORY_ID, workflow: KIT_RELEASE_WORKFLOW, ref: KIT_RELEASE_REF };
const SIGNERS = [workflowSigner('teamrig/teamrig', RELEASE), workflowSigner('teamrig/core', RELEASE)];
const LIST: AttestedList = { name: attestedListName('0.550.0'), sha256: '7e808a7ed6af83fe7a701091e190c187169147a0ad87b7ad0747d8f00f67b520' };

describe('kitReleaseAttestations', () => {
  it("reads teamrig's release repository by the name it is cloned from first, then by the name it is to be renamed to", () => {
    assert.deepEqual(KIT_RELEASE_NAMES, [repositorySlugOf(KIT_RELEASE_REPO), 'teamrig/core']);
  });

  it('serves what the repository holds, held to its release workflow on main under either name and its ID', async () => {
    const http = new FakeHttp().answers('GET', attestationsUrl('teamrig/teamrig', SHA), 200, JSON.stringify({ attestations: [{ bundle: { a: 1 } }] }));
    assert.deepEqual(await kitReleaseAttestations(http).bundlesOf(SHA), { kind: 'served', bundles: [{ a: 1 }], signers: SIGNERS });
  });

  it('reads the new name once the old one answers with the redirect GitHub gives a renamed repository', async () => {
    const http = new FakeHttp()
      .answers('GET', attestationsUrl('teamrig/teamrig', SHA), 301, '{"message":"Moved Permanently"}')
      .answers('GET', attestationsUrl('teamrig/core', SHA), 200, JSON.stringify({ attestations: [{ bundle: { a: 1 } }] }));
    assert.deepEqual(await kitReleaseAttestations(http).bundlesOf(SHA), { kind: 'served', bundles: [{ a: 1 }], signers: SIGNERS });
  });

  it("verifies a real release's bundle, signed under the old name, with the pinned trusted root, and refuses it for another list", async () => {
    const bundle: unknown = JSON.parse(await readFile(FIXTURE, 'utf8'));
    assert.deepEqual(await sigstoreVerifier()(bundle, SIGNERS, LIST), { kind: 'verified', sha256: LIST.sha256 });
    assert.equal((await sigstoreVerifier()(bundle, SIGNERS, { ...LIST, name: attestedListName('0.551.0') })).kind, 'failed');
  });

  it('refuses that bundle held to another repository ID under the same names', async () => {
    const bundle: unknown = JSON.parse(await readFile(FIXTURE, 'utf8'));
    const other = { ...RELEASE, repositoryId: '1' };
    const check = await sigstoreVerifier()(bundle, [workflowSigner('teamrig/teamrig', other), workflowSigner('teamrig/core', other)], LIST);
    assert.equal(check.kind, 'failed');
  });
});
