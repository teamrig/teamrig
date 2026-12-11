import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { derUtf8String, exactly, releasePolicy, verifyListBundle, type ReleaseSigner } from './kit-sigstore.ts';
import { SIGSTORE_TRUSTED_ROOT } from './sigstore-trusted-root.ts';

// A real attestation: the bundle the attestations API served for teamrig 0.550.0's integrity list, signed by the
// release workflow on main. Every failing case below is a copy of it with one part changed.
const FIXTURE = join(import.meta.dirname, 'testdata', 'teamrig-v0.550.0.sigstore.json');
const LIST = { name: 'teamrig-v0.550.0.integrity.json', sha256: '7e808a7ed6af83fe7a701091e190c187169147a0ad87b7ad0747d8f00f67b520' };
const SIGNER: ReleaseSigner = { slug: 'teamrig/teamrig', workflow: '.github/workflows/release.yml', ref: 'refs/heads/main' };

async function bundle(): Promise<JsonRecord> {
  const value: unknown = JSON.parse(await readFile(FIXTURE, 'utf8'));
  assert.ok(isRecord(value));
  return value;
}

function withPayload(original: JsonRecord, edit: (statement: string) => string): JsonRecord {
  const envelope = original['dsseEnvelope'];
  assert.ok(isRecord(envelope));
  const payload = envelope['payload'];
  assert.equal(typeof payload, 'string');
  const text = Buffer.from(String(payload), 'base64').toString('utf8');
  return { ...original, dsseEnvelope: { ...envelope, payload: Buffer.from(edit(text), 'utf8').toString('base64') } };
}

describe('verifyListBundle', () => {
  it('verifies the release workflow attestation of a real release list', async () => {
    assert.deepEqual(verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, SIGNER, LIST), { kind: 'verified', sha256: LIST.sha256 });
  });

  it('fails another list digest under the same name', async () => {
    const check = verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, SIGNER, { ...LIST, sha256: '0'.repeat(64) });
    assert.equal(check.kind, 'failed');
  });

  it('fails the list of another release, its name not the subject', async () => {
    const check = verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, SIGNER, { ...LIST, name: 'teamrig-v0.551.0.integrity.json' });
    assert.equal(check.kind, 'failed');
  });

  it('fails a statement edited after signing', async () => {
    const edited = withPayload(await bundle(), (text) => text.replace('teamrig-v0.550.0', 'teamrig-v0.551.0'));
    const check = verifyListBundle(edited, SIGSTORE_TRUSTED_ROOT, SIGNER, { ...LIST, name: 'teamrig-v0.551.0.integrity.json' });
    assert.equal(check.kind, 'failed');
    assert.match(check.kind === 'failed' ? check.why : '', /did not verify/u);
  });

  for (const [what, signer] of [
    ['another repository', { ...SIGNER, slug: 'teamrig/teamrig-pane' }],
    ['another workflow', { ...SIGNER, workflow: '.github/workflows/ci.yml' }],
    ['another ref', { ...SIGNER, ref: 'refs/heads/release' }],
  ] as const) {
    it(`fails a signer of ${what}`, async () => {
      const check = verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, signer, LIST);
      assert.equal(check.kind, 'failed');
    });
  }

  it('fails against a trusted root without the Fulcio and Rekor keys that signed it', async () => {
    const root = { mediaType: 'application/vnd.dev.sigstore.trustedroot+json;version=0.1', tlogs: [], certificateAuthorities: [], ctlogs: [], timestampAuthorities: [] };
    assert.equal(verifyListBundle(await bundle(), root, SIGNER, LIST).kind, 'failed');
  });

  it('fails what is no bundle', () => {
    assert.equal(verifyListBundle({ mediaType: 'text/plain' }, SIGSTORE_TRUSTED_ROOT, SIGNER, LIST).kind, 'failed');
  });
});

describe('releasePolicy', () => {
  // The whole policy, written out apart from the code: the signer specs above fail at the SAN first, so only this one
  // fails when the runner, repository or ref line is dropped (the runner line is gh's --deny-self-hosted-runners).
  it('holds the workflow SAN, the GitHub Actions issuer, a GitHub-hosted runner and the repository and ref', () => {
    const utf8 = (text: string): Buffer => Buffer.concat([Buffer.from([0x0c, text.length]), Buffer.from(text, 'utf8')]);
    assert.deepEqual(releasePolicy(SIGNER), {
      subjectAlternativeName: /^https:\/\/github\.com\/teamrig\/teamrig\/\.github\/workflows\/release\.yml@refs\/heads\/main$/u,
      extensions: { issuer: 'https://token.actions.githubusercontent.com' },
      oids: [
        { oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 11] }, value: utf8('github-hosted') },
        { oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 12] }, value: utf8('https://github.com/teamrig/teamrig') },
        { oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 14] }, value: utf8('refs/heads/main') },
      ],
    });
  });
});

describe('exactly', () => {
  it('matches the name alone, not a longer one or one with a dot standing for any character', () => {
    const pattern = exactly('https://github.com/a/b/.github/workflows/release.yml@refs/heads/main');
    assert.ok(pattern.test('https://github.com/a/b/.github/workflows/release.yml@refs/heads/main'));
    assert.ok(!pattern.test('https://github.com/a/b/.github/workflows/release.yml@refs/heads/main-x'));
    assert.ok(!pattern.test('https://github.com/a/b/.github/workflows/releaseXyml@refs/heads/main'));
  });
});

describe('derUtf8String', () => {
  it('writes the short and long length forms', () => {
    assert.deepEqual(derUtf8String('ab'), Buffer.from([0x0c, 2, 0x61, 0x62]));
    assert.deepEqual(derUtf8String('a'.repeat(200)).subarray(0, 3), Buffer.from([0x0c, 0x81, 200]));
    assert.deepEqual(derUtf8String('a'.repeat(300)).subarray(0, 4), Buffer.from([0x0c, 0x82, 1, 44]));
  });
});
