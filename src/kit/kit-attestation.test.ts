import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { isRecord } from '../core/guards.ts';
import { CLIENT_MANIFEST, clientFileHash } from '../exec/client-integrity.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import {
  ATTESTATIONS_HEADERS,
  attestationsUrl,
  attestedListName,
  checkAttestation,
  KIT_RELEASE_REF,
  KIT_RELEASE_WORKFLOW,
  releaseSlugOf,
  servedBundles,
  sigstoreVerifier,
  type BundleVerifier,
} from './kit-attestation.ts';
import { KIT_RELEASE_REPO, type KitRelease } from './kit-release.ts';
import type { AttestedList, ReleaseSigner } from './kit-sigstore.ts';

const PLUGIN = join('/srv/ada/.teamrig/install/kit-update-7', 'plugins', 'teamrig');
const RELEASE: KitRelease = { tag: 'v0.510.0', commit: 'a'.repeat(40), version: '0.510.0' };
const LIST = '{\n  "files": {\n    "dist/cli/main.js": "abc"\n  }\n}\n';
const SHA = clientFileHash(LIST);
const API_URL = attestationsUrl('teamrig/teamrig', SHA);
const FIXTURE = join(import.meta.dirname, 'testdata', 'teamrig-v0.550.0.sigstore.json');

/** The API's answer serving these bundles. */
function served(...bundles: readonly unknown[]): string {
  return JSON.stringify({ attestations: bundles.map((bundle) => ({ repository_id: 1, bundle_url: 'https://example.test/b', bundle })) });
}

describe('kit attestation', () => {
  let files: MemoryFiles;
  let http: FakeHttp;
  let asked: { readonly bundle: unknown; readonly signer: ReleaseSigner; readonly list: AttestedList }[];

  /** A verifier passing a bundle `{ good: true }` and failing any other, naming it. */
  const verify: BundleVerifier = async (bundle, signer, list) => {
    asked.push({ bundle, signer, list });
    return isRecord(bundle) && bundle['good'] === true ? { kind: 'verified', sha256: list.sha256 } : { kind: 'failed', why: 'the bundle did not verify: bad' };
  };

  beforeEach(async () => {
    files = new MemoryFiles();
    http = new FakeHttp();
    asked = [];
    await files.write(join(PLUGIN, CLIENT_MANIFEST), LIST);
  });

  it('reads the release repository as owner/name from its clone URL, and nothing else', () => {
    assert.equal(releaseSlugOf(KIT_RELEASE_REPO), 'teamrig/teamrig');
    assert.equal(releaseSlugOf('https://github.com/ada/tool'), 'ada/tool');
    assert.equal(releaseSlugOf('git@github.com:ada/tool.git'), undefined);
    assert.equal(releaseSlugOf('https://github.com/ada/tool/tree/main'), undefined);
  });

  it('asks the attestations API for what is filed under the list digest, anonymously, and checks each bundle for the release workflow on main', async () => {
    http.answers('GET', API_URL, 200, served({ good: true }));
    assert.deepEqual(await checkAttestation({ http, files, verify }, RELEASE, PLUGIN), { kind: 'verified', sha256: SHA });
    assert.deepEqual(http.requests, [{ method: 'GET', url: `https://api.github.com/repos/teamrig/teamrig/attestations/sha256:${SHA}?per_page=100`, headers: ATTESTATIONS_HEADERS }]);
    assert.deepEqual(asked, [
      {
        bundle: { good: true },
        signer: { slug: 'teamrig/teamrig', workflow: KIT_RELEASE_WORKFLOW, ref: KIT_RELEASE_REF },
        list: { name: attestedListName('0.510.0'), sha256: SHA },
      },
    ]);
  });

  it('hashes a list checked out with CRLF line ends as the build wrote it, with LF', async () => {
    await files.write(join(PLUGIN, CLIENT_MANIFEST), LIST.replace(/\n/gu, '\r\n'));
    http.answers('GET', API_URL, 200, served({ good: true }));
    assert.deepEqual(await checkAttestation({ http, files, verify }, RELEASE, PLUGIN), { kind: 'verified', sha256: SHA });
  });

  it('passes when one bundle of several verifies, as another workflow may attest the same file', async () => {
    http.answers('GET', API_URL, 200, served({ good: false }, { good: true }));
    assert.equal((await checkAttestation({ http, files, verify }, RELEASE, PLUGIN)).kind, 'verified');
    assert.equal(asked.length, 2);
  });

  it('refuses two bundles that both verify, as more than one', async () => {
    http.answers('GET', API_URL, 200, served({ good: true }, { good: true }));
    assert.deepEqual(await checkAttestation({ http, files, verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `v0.510.0's integrity list (sha256 ${SHA}) has 2 verified attestations, not exactly one, so which one stands stays unsaid`,
    });
  });

  it('refuses when no bundle verifies, naming why each failed', async () => {
    http.answers('GET', API_URL, 200, served({ good: false }));
    assert.deepEqual(await checkAttestation({ http, files, verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `v0.510.0's integrity list (sha256 ${SHA}) has no attestation the release workflow signed on refs/heads/main for teamrig-v0.510.0.integrity.json: the bundle did not verify: bad`,
    });
  });

  it('refuses an empty list of attestations', async () => {
    http.answers('GET', API_URL, 200, served());
    const check = await checkAttestation({ http, files, verify }, RELEASE, PLUGIN);
    assert.deepEqual(check, {
      kind: 'failed',
      why: `v0.510.0's integrity list (sha256 ${SHA}) has no attestation the release workflow signed on refs/heads/main for teamrig-v0.510.0.integrity.json`,
    });
  });

  it('refuses a digest with no attestation (404), another status, an answer of another shape and no answer, each named', async () => {
    const what = `v0.510.0's integrity list (sha256 ${SHA})`;
    http.answers('GET', API_URL, 404, '{"message":"Not Found"}');
    assert.deepEqual(await checkAttestation({ http, files, verify }, RELEASE, PLUGIN), { kind: 'failed', why: `${what} has no attestation in teamrig/teamrig` });
    http = new FakeHttp().answers('GET', API_URL, 403, '{"message":"API rate limit exceeded"}');
    assert.deepEqual(await checkAttestation({ http, files, verify }, RELEASE, PLUGIN), { kind: 'failed', why: `${what}: the attestations API answered HTTP 403` });
    http = new FakeHttp().answers('GET', API_URL, 200, '[]');
    assert.deepEqual(await checkAttestation({ http, files, verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `${what}: the attestations API's answer is no list of attestations`,
    });
    http = new FakeHttp().failsOn('GET', API_URL, 'the server could not be reached (ENOTFOUND)');
    assert.deepEqual(await checkAttestation({ http, files, verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `${what}: the attestations API: the server could not be reached (ENOTFOUND)`,
    });
    assert.deepEqual(asked, []);
  });

  it('refuses a release with no integrity list, asking nothing', async () => {
    assert.deepEqual(await checkAttestation({ http, files: new MemoryFiles(), verify }, RELEASE, PLUGIN), {
      kind: 'failed',
      why: `v0.510.0 has no ${CLIENT_MANIFEST} to check the attestation of`,
    });
    assert.deepEqual(http.requests, []);
  });

  it("reads each entry's bundle, skipping an entry with none, and nothing from text of another shape", () => {
    assert.deepEqual(servedBundles(JSON.stringify({ attestations: [{ bundle: { a: 1 } }, { bundle_url: 'u' }, 'x', { bundle: 2 }] })), [{ a: 1 }, 2]);
    assert.equal(servedBundles('not json'), undefined);
    assert.equal(servedBundles('{"attestations":{}}'), undefined);
  });

  it("verifies a real release's bundle with the pinned trusted root, and refuses it for another list", async () => {
    const bundle: unknown = JSON.parse(await readFile(FIXTURE, 'utf8'));
    const signer: ReleaseSigner = { slug: 'teamrig/teamrig', workflow: KIT_RELEASE_WORKFLOW, ref: KIT_RELEASE_REF };
    const list: AttestedList = { name: attestedListName('0.550.0'), sha256: '7e808a7ed6af83fe7a701091e190c187169147a0ad87b7ad0747d8f00f67b520' };
    assert.deepEqual(await sigstoreVerifier()(bundle, signer, list), { kind: 'verified', sha256: list.sha256 });
    assert.equal((await sigstoreVerifier()(bundle, signer, { ...list, name: attestedListName('0.551.0') })).kind, 'failed');
  });

  it('loads no Sigstore code until a bundle is checked: every CLI start, hooks included, imports these modules', async () => {
    const sigstore = /^import\s+(?!type\s)[^;]*from\s+'(?:@sigstore\/[^']+|\.\/kit-sigstore\.ts|\.\/sigstore-trusted-root\.ts)'/mu;
    for (const module of ['kit-attestation.ts', 'kit-update.ts']) {
      const source = await readFile(join(import.meta.dirname, module), 'utf8');
      assert.doesNotMatch(source, sigstore, `${module} imports Sigstore code at load`);
    }
  });
});
