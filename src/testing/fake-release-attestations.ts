import { isRecord } from '../core/guards.ts';
import { clientFileHash } from '../exec/client-integrity.ts';
import type { AttestationRead, BundleVerifier, ReleaseAttestations } from '../kit/kit-attestation.ts';
import type { SignerPolicy } from '../kit/kit-sigstore.ts';

/** The signer policy the fake serves with each bundle: an invented release workflow, which `verify` does not read. */
export const FAKE_RELEASE_SIGNER: SignerPolicy = {
  subjectAlternativeName: 'https://ci.example.test/acme/tool/release@refs/heads/main',
  issuer: 'https://token.ci.example.test',
  runnerEnvironment: 'hosted',
  sourceRepositoryUri: 'https://ci.example.test/acme/tool',
  sourceRepositoryRef: 'refs/heads/main',
  sourceRepositoryIdentifier: '1',
};

/**
 * The release host's attestations held in memory, with the verifier that goes with them: a test files an attestation
 * of a list's text under a subject name, the port serves it under that text's digest (missing in `where` where none is
 * filed), and `verify` passes a served bundle only for the list and name it was filed for. Each bundle is a plain
 * `{subject, sha256}` record standing in for a Sigstore bundle, whose real check kit-sigstore.test.ts covers on a
 * recorded one, and the host's API the adapter's own spec covers.
 */
export class FakeReleaseAttestations implements ReleaseAttestations {
  /** The digests asked for, in order. */
  readonly asked: string[] = [];
  private readonly filed = new Map<string, string[]>();
  /** The repository a missing attestation is named as looked for in. */
  private readonly where: string;

  constructor(where: string = 'teamrig/teamrig') {
    this.where = where;
  }

  /** Files an attestation of the list `text` under the subject `name`. */
  attest(text: string, name: string): this {
    const sha256 = clientFileHash(text);
    this.filed.set(sha256, [...(this.filed.get(sha256) ?? []), name]);
    return this;
  }

  async bundlesOf(sha256: string): Promise<AttestationRead> {
    this.asked.push(sha256);
    const names = this.filed.get(sha256);
    if (names === undefined) return { kind: 'missing', where: this.where };
    return { kind: 'served', bundles: names.map((subject) => ({ subject, sha256 })), signers: [FAKE_RELEASE_SIGNER] };
  }

  /** Passes a bundle filed for exactly this list's digest and subject name. */
  readonly verify: BundleVerifier = async (bundle, _signers, list) => {
    if (!isRecord(bundle) || bundle['sha256'] !== list.sha256) return { kind: 'failed', why: 'the bundle is for another digest' };
    if (bundle['subject'] !== list.name) return { kind: 'failed', why: `the bundle names ${String(bundle['subject'])}, not ${list.name}` };
    return { kind: 'verified', sha256: list.sha256 };
  };
}
