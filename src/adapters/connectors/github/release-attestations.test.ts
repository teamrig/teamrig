import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { FakeHttp } from '../../../testing/fake-http.ts';
import {
  ATTESTATIONS_HEADERS,
  attestationsUrl,
  githubReleaseAttestations,
  repositorySlugOf,
  servedBundles,
  workflowSigner,
  type ReleaseWorkflow,
} from './release-attestations.ts';

const SHA = 'b'.repeat(64);
const RELEASE: ReleaseWorkflow = { repo: 'https://github.com/acme/tool.git', workflow: '.github/workflows/release.yml', ref: 'refs/heads/main' };
const API_URL = attestationsUrl('acme/tool', SHA);

/** The API's answer serving these bundles. */
function served(...bundles: readonly unknown[]): string {
  return JSON.stringify({ attestations: bundles.map((bundle) => ({ repository_id: 1, bundle_url: 'https://example.test/b', bundle })) });
}

describe('GitHub release attestations', () => {
  let http: FakeHttp;

  beforeEach(() => {
    http = new FakeHttp();
  });

  it('reads the repository as owner/name from its clone URL, and nothing else', () => {
    assert.equal(repositorySlugOf('https://github.com/acme/tool.git'), 'acme/tool');
    assert.equal(repositorySlugOf('https://github.com/acme/tool'), 'acme/tool');
    assert.equal(repositorySlugOf('git@github.com:acme/tool.git'), undefined);
    assert.equal(repositorySlugOf('https://github.com/acme/tool/tree/main'), undefined);
  });

  it('asks the attestations API for what is filed under the digest, anonymously, and serves each bundle with the workflow signer', async () => {
    http.answers('GET', API_URL, 200, served({ a: 1 }, { b: 2 }));
    assert.deepEqual(await githubReleaseAttestations(http, RELEASE).bundlesOf(SHA), {
      kind: 'served',
      bundles: [{ a: 1 }, { b: 2 }],
      signer: workflowSigner('acme/tool', RELEASE.workflow, RELEASE.ref),
    });
    assert.deepEqual(http.requests, [{ method: 'GET', url: `https://api.github.com/repos/acme/tool/attestations/sha256:${SHA}?per_page=100`, headers: ATTESTATIONS_HEADERS }]);
  });

  it('holds the signer to the workflow SAN, the GitHub Actions issuer, a GitHub-hosted runner and the repository and ref', () => {
    assert.deepEqual(workflowSigner('acme/tool', '.github/workflows/release.yml', 'refs/heads/main'), {
      subjectAlternativeName: 'https://github.com/acme/tool/.github/workflows/release.yml@refs/heads/main',
      issuer: 'https://token.actions.githubusercontent.com',
      runnerEnvironment: 'github-hosted',
      sourceRepositoryUri: 'https://github.com/acme/tool',
      sourceRepositoryRef: 'refs/heads/main',
    });
  });

  it('answers a digest with no attestation (404) as missing in the repository', async () => {
    http.answers('GET', API_URL, 404, '{"message":"Not Found"}');
    assert.deepEqual(await githubReleaseAttestations(http, RELEASE).bundlesOf(SHA), { kind: 'missing', where: 'acme/tool' });
  });

  it('fails another status, an answer of another shape and no answer, each named', async () => {
    http.answers('GET', API_URL, 403, '{"message":"API rate limit exceeded"}');
    assert.deepEqual(await githubReleaseAttestations(http, RELEASE).bundlesOf(SHA), { kind: 'failed', why: 'the attestations API answered HTTP 403' });
    http = new FakeHttp().answers('GET', API_URL, 200, '[]');
    assert.deepEqual(await githubReleaseAttestations(http, RELEASE).bundlesOf(SHA), {
      kind: 'failed',
      why: "the attestations API's answer is no list of attestations",
    });
    http = new FakeHttp().failsOn('GET', API_URL, 'the server could not be reached (ENOTFOUND)');
    assert.deepEqual(await githubReleaseAttestations(http, RELEASE).bundlesOf(SHA), {
      kind: 'failed',
      why: 'the attestations API: the server could not be reached (ENOTFOUND)',
    });
  });

  it('fails a release repository that is no GitHub repository, asking nothing', async () => {
    const other = githubReleaseAttestations(http, { ...RELEASE, repo: 'https://example.test/acme/tool.git' });
    assert.deepEqual(await other.bundlesOf(SHA), {
      kind: 'failed',
      why: 'the release repository https://example.test/acme/tool.git is no GitHub repository an attestation can be read from',
    });
    assert.deepEqual(http.requests, []);
  });

  it("reads each entry's bundle, skipping an entry with none, and nothing from text of another shape", () => {
    assert.deepEqual(servedBundles(JSON.stringify({ attestations: [{ bundle: { a: 1 } }, { bundle_url: 'u' }, 'x', { bundle: 2 }] })), [{ a: 1 }, 2]);
    assert.equal(servedBundles('not json'), undefined);
    assert.equal(servedBundles('{"attestations":{}}'), undefined);
  });
});
