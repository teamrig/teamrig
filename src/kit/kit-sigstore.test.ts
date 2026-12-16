import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { checkStatement, derUtf8String, exactly, IN_TOTO_PAYLOAD_TYPE, KIT_PROVENANCE_PREDICATE, releasePolicy, verifyListBundle, type SignerPolicy } from './kit-sigstore.ts';
import { SIGSTORE_TRUSTED_ROOT } from './sigstore-trusted-root.ts';

// A real attestation: the bundle the attestations API served for teamrig 0.550.0's integrity list, signed by the
// release workflow on main. Every failing case below is a copy of it with one part changed.
const FIXTURE = join(import.meta.dirname, 'testdata', 'teamrig-v0.550.0.sigstore.json');
const LIST = { name: 'teamrig-v0.550.0.integrity.json', sha256: '7e808a7ed6af83fe7a701091e190c187169147a0ad87b7ad0747d8f00f67b520' };
// The policy the release repository's adapter gives for its release workflow on main.
const SIGNER: SignerPolicy = {
  subjectAlternativeName: 'https://github.com/teamrig/teamrig/.github/workflows/release.yml@refs/heads/main',
  issuer: 'https://token.actions.githubusercontent.com',
  runnerEnvironment: 'github-hosted',
  sourceRepositoryUri: 'https://github.com/teamrig/teamrig',
  sourceRepositoryRef: 'refs/heads/main',
  sourceRepositoryIdentifier: '1418698311',
};
// The same repository under the name it is to be renamed to: its ID is kept, the names in its certificates change.
const RENAMED: SignerPolicy = {
  ...SIGNER,
  subjectAlternativeName: 'https://github.com/teamrig/core/.github/workflows/release.yml@refs/heads/main',
  sourceRepositoryUri: 'https://github.com/teamrig/core',
};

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
    assert.deepEqual(verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, [SIGNER], LIST), { kind: 'verified', sha256: LIST.sha256 });
  });

  it('fails another list digest under the same name', async () => {
    const check = verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, [SIGNER], { ...LIST, sha256: '0'.repeat(64) });
    assert.equal(check.kind, 'failed');
  });

  it('fails the list of another release, its name not the subject', async () => {
    const check = verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, [SIGNER], { ...LIST, name: 'teamrig-v0.551.0.integrity.json' });
    assert.equal(check.kind, 'failed');
  });

  it('fails a statement edited after signing', async () => {
    const edited = withPayload(await bundle(), (text) => text.replace('teamrig-v0.550.0', 'teamrig-v0.551.0'));
    const check = verifyListBundle(edited, SIGSTORE_TRUSTED_ROOT, [SIGNER], { ...LIST, name: 'teamrig-v0.551.0.integrity.json' });
    assert.equal(check.kind, 'failed');
    assert.match(check.kind === 'failed' ? check.why : '', /did not verify/u);
  });

  // Each case changes one value of the policy alone, so each line of releasePolicy is held against the real certificate.
  for (const [what, signer] of [
    ['another workflow', { ...SIGNER, subjectAlternativeName: 'https://github.com/teamrig/teamrig/.github/workflows/ci.yml@refs/heads/main' }],
    ['another issuer', { ...SIGNER, issuer: 'https://issuer.example.test' }],
    ['a self-hosted runner', { ...SIGNER, runnerEnvironment: 'self-hosted' }],
    ['another repository', { ...SIGNER, sourceRepositoryUri: 'https://github.com/teamrig/teamrig-pane' }],
    ['another ref', { ...SIGNER, sourceRepositoryRef: 'refs/heads/release' }],
    ['another repository under the same name', { ...SIGNER, sourceRepositoryIdentifier: '1418698312' }],
  ] as const) {
    it(`fails a signer of ${what}`, async () => {
      const check = verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, [signer], LIST);
      assert.equal(check.kind, 'failed');
    });
  }

  it("verifies a release signed under the repository's old name when the signers name it beside the new one, in either order", async () => {
    assert.deepEqual(verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, [RENAMED, SIGNER], LIST), { kind: 'verified', sha256: LIST.sha256 });
    assert.deepEqual(verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, [SIGNER, RENAMED], LIST), { kind: 'verified', sha256: LIST.sha256 });
  });

  it('fails a release signed under the old name against the new name alone, naming why', async () => {
    const check = verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, [RENAMED], LIST);
    assert.equal(check.kind, 'failed');
    assert.match(check.kind === 'failed' ? check.why : '', /did not verify/u);
  });

  it('fails with no signer policy to hold the bundle to', async () => {
    assert.deepEqual(verifyListBundle(await bundle(), SIGSTORE_TRUSTED_ROOT, [], LIST), { kind: 'failed', why: 'no signer policy was given to hold the bundle to' });
  });

  it('fails against a trusted root without the Fulcio and Rekor keys that signed it', async () => {
    const root = { mediaType: 'application/vnd.dev.sigstore.trustedroot+json;version=0.1', tlogs: [], certificateAuthorities: [], ctlogs: [], timestampAuthorities: [] };
    assert.equal(verifyListBundle(await bundle(), root, [SIGNER], LIST).kind, 'failed');
  });

  it('fails what is no bundle', () => {
    assert.equal(verifyListBundle({ mediaType: 'text/plain' }, SIGSTORE_TRUSTED_ROOT, [SIGNER], LIST).kind, 'failed');
  });
});

describe('releasePolicy', () => {
  // The whole policy, written out apart from the code: each value of the signer in its place, the SAN anchored.
  it('holds the workflow SAN whole, the issuer, and the runner, repository and ref as their Fulcio extensions', () => {
    const utf8 = (text: string): Buffer => Buffer.concat([Buffer.from([0x0c, text.length]), Buffer.from(text, 'utf8')]);
    assert.deepEqual(releasePolicy(SIGNER), {
      subjectAlternativeName: /^https:\/\/github\.com\/teamrig\/teamrig\/\.github\/workflows\/release\.yml@refs\/heads\/main$/u,
      extensions: { issuer: 'https://token.actions.githubusercontent.com' },
      oids: [
        { oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 11] }, value: utf8('github-hosted') },
        { oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 12] }, value: utf8('https://github.com/teamrig/teamrig') },
        { oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 14] }, value: utf8('refs/heads/main') },
        { oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 15] }, value: utf8('1418698311') },
      ],
    });
  });
});

describe('checkStatement', () => {
  const envelope = (statement: unknown, payloadType = IN_TOTO_PAYLOAD_TYPE) => ({ payloadType, payload: Buffer.from(typeof statement === 'string' ? statement : JSON.stringify(statement)) });
  const subject = (name: string, sha256: string) => ({ name, digest: { sha256 } });
  const statement = (subjects: unknown) => ({ predicateType: KIT_PROVENANCE_PREDICATE, subject: subjects });

  it('verifies a provenance statement of the list alone, skipping a subject entry that is no record', () => {
    assert.deepEqual(checkStatement(envelope(statement([7, subject(LIST.name, LIST.sha256)])), LIST), { kind: 'verified', sha256: LIST.sha256 });
  });

  it('fails a bare message, another payload type, a payload that is no JSON, another predicate or no subject list', () => {
    const cases: [ReturnType<typeof envelope> | undefined, RegExp][] = [
      [undefined, /signs a message/u],
      [envelope(statement([subject(LIST.name, LIST.sha256)]), 'text/plain'), /payload is text\/plain/u],
      [envelope('{not json'), /no .* provenance/u],
      [envelope({ predicateType: 'other', subject: [subject(LIST.name, LIST.sha256)] }), /no .* provenance/u],
      [envelope({ predicateType: KIT_PROVENANCE_PREDICATE, subject: 'one' }), /no .* provenance/u],
    ];
    for (const [given, why] of cases) {
      const check = checkStatement(given, LIST);
      assert.equal(check.kind, 'failed');
      assert.match(check.kind === 'failed' ? check.why : '', why);
    }
  });

  it('fails a statement of no subject, of two, or of another name or digest', () => {
    const cases: [unknown[], RegExp][] = [
      [[], /0 subjects/u],
      [[subject(LIST.name, LIST.sha256), subject('other', LIST.sha256)], /2 subjects/u],
      [[subject('other', LIST.sha256)], /attests no subject/u],
      [[subject(LIST.name, 'f'.repeat(64))], /attests no subject/u],
    ];
    for (const [subjects, why] of cases) {
      const check = checkStatement(envelope(statement(subjects)), LIST);
      assert.match(check.kind === 'failed' ? check.why : 'verified', why);
    }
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
