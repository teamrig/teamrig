import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { isRecord } from '../core/guards.ts';
import { CLIENT_MANIFEST, clientFileHash } from '../exec/client-integrity.ts';
import { FAKE_RELEASE_SIGNER } from '../testing/fake-release-attestations.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { attestedListName, checkAttestation, type AttestationRead, type BundleVerifier, type ReleaseAttestations } from './kit-attestation.ts';
import type { KitRelease } from './kit-release.ts';
import type { AttestedList, SignerPolicy } from './kit-sigstore.ts';

const PLUGIN = join('/srv/ada/.teamrig/install/kit-update-7', 'plugins', 'teamrig');
const RELEASE: KitRelease = { tag: 'v0.510.0', commit: 'a'.repeat(40), version: '0.510.0' };
const LIST = '{\n  "files": {\n    "dist/cli/main.js": "abc"\n  }\n}\n';
const SHA = clientFileHash(LIST);

/** A release host answering every digest with `read`, recording the digests asked for. */
class AnsweringAttestations implements ReleaseAttestations {
  readonly asked: string[] = [];
  private readonly read: AttestationRead;

  constructor(read: AttestationRead) {
    this.read = read;
  }

  async bundlesOf(sha256: string): Promise<AttestationRead> {
    this.asked.push(sha256);
    return this.read;
  }
}

/** A host serving these bundles under the fake signer. */
function served(...bundles: readonly unknown[]): AnsweringAttestations {
  return new AnsweringAttestations({ kind: 'served', bundles, signers: [FAKE_RELEASE_SIGNER] });
}

describe('kit attestation', () => {
  let files: MemoryFiles;
  let asked: { readonly bundle: unknown; readonly signers: readonly SignerPolicy[]; readonly list: AttestedList }[];

  /** A verifier passing a bundle `{ good: true }` and failing any other, naming it. */
  const verify: BundleVerifier = async (bundle, signers, list) => {
    asked.push({ bundle, signers, list });
    return isRecord(bundle) && bundle['good'] === true ? { kind: 'verified', sha256: list.sha256 } : { kind: 'failed', why: 'the bundle did not verify: bad' };
  };

  beforeEach(async () => {
    files = new MemoryFiles();
    asked = [];
    await files.write(join(PLUGIN, CLIENT_MANIFEST), LIST);
  });

  it("asks the release host for what is filed under the list digest and checks each bundle under the host's signer policy", async () => {
    const attestations = served({ good: true });
    assert.deepEqual(await checkAttestation({ attestations, files, verify }, RELEASE, PLUGIN), { kind: 'verified', sha256: SHA });
    assert.deepEqual(attestations.asked, [SHA]);
    assert.deepEqual(asked, [{ bundle: { good: true }, signers: [FAKE_RELEASE_SIGNER], list: { name: attestedListName('0.510.0'), sha256: SHA } }]);
  });

  it('hashes a list checked out with CRLF line ends as the build wrote it, with LF', async () => {
    await files.write(join(PLUGIN, CLIENT_MANIFEST), LIST.replace(/\n/gu, '\r\n'));
    assert.deepEqual(await checkAttestation({ attestations: served({ good: true }), files, verify }, RELEASE, PLUGIN), { kind: 'verified', sha256: SHA });
  });

  it('passes when one bundle of several verifies, as another workflow may attest the same file', async () => {
    assert.equal((await checkAttestation({ attestations: served({ good: false }, { good: true }), files, verify }, RELEASE, PLUGIN)).kind, 'verified');
    assert.equal(asked.length, 2);
  });

  it('refuses two bundles that both verify, as more than one', async () => {
    assert.deepEqual(await checkAttestation({ attestations: served({ good: true }, { good: true }), files, verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `v0.510.0's integrity list (sha256 ${SHA}) has 2 verified attestations, not exactly one, so which one stands stays unsaid`,
    });
  });

  it('refuses when no bundle verifies, naming why each failed', async () => {
    assert.deepEqual(await checkAttestation({ attestations: served({ good: false }), files, verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `v0.510.0's integrity list (sha256 ${SHA}) has no attestation the release workflow signed on refs/heads/main for teamrig-v0.510.0.integrity.json: the bundle did not verify: bad`,
    });
  });

  it('refuses an empty list of attestations', async () => {
    assert.deepEqual(await checkAttestation({ attestations: served(), files, verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `v0.510.0's integrity list (sha256 ${SHA}) has no attestation the release workflow signed on refs/heads/main for teamrig-v0.510.0.integrity.json`,
    });
  });

  it('refuses a digest with no attestation and one the host could not read, each named, verifying nothing', async () => {
    const what = `v0.510.0's integrity list (sha256 ${SHA})`;
    const missing = new AnsweringAttestations({ kind: 'missing', where: 'acme/tool' });
    assert.deepEqual(await checkAttestation({ attestations: missing, files, verify }, RELEASE, PLUGIN), { kind: 'failed', why: `${what} has no attestation in acme/tool` });
    const failed = new AnsweringAttestations({ kind: 'failed', why: 'the attestations API answered HTTP 403' });
    assert.deepEqual(await checkAttestation({ attestations: failed, files, verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `${what}: the attestations API answered HTTP 403`,
    });
    assert.deepEqual(asked, []);
  });

  it('refuses a release with no integrity list, asking nothing', async () => {
    const attestations = served({ good: true });
    assert.deepEqual(await checkAttestation({ attestations, files: new MemoryFiles(), verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `v0.510.0 has no ${CLIENT_MANIFEST} to check the attestation of`,
    });
    assert.deepEqual(attestations.asked, []);
  });

  it('loads no Sigstore code until a bundle is checked: every CLI start, hooks included, imports these modules', async () => {
    const sigstore = /^import\s+(?!type\s)[^;]*from\s+'(?:@sigstore\/[^']+|\.\/kit-sigstore\.ts|\.\/sigstore-trusted-root\.ts)'/mu;
    for (const module of ['kit-attestation.ts', 'kit-update.ts']) {
      const source = await readFile(join(import.meta.dirname, module), 'utf8');
      assert.doesNotMatch(source, sigstore, `${module} imports Sigstore code at load`);
    }
  });
});
