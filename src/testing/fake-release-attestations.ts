import { isRecord } from '../core/guards.ts';
import type { HttpClient, HttpRequest, HttpResult } from '../core/http.ts';
import { clientFileHash } from '../exec/client-integrity.ts';
import { attestationsUrl, type BundleVerifier } from '../kit/kit-attestation.ts';
import { KIT_RELEASE_REPO } from '../kit/kit-release.ts';

/** The release repository's slug, as the attestations API's URL names it. */
const SLUG = KIT_RELEASE_REPO.replace(/^https:\/\/github\.com\//u, '').replace(/\.git$/u, '');

/** The part of an attestations URL before the digest, which every request this fake answers starts with. */
const URL_PREFIX = attestationsUrl(SLUG, '').replace(/\?.*$/u, '');

/**
 * GitHub's attestations API for the release repository, held in memory, with the verifier that goes with it: a test
 * files an attestation of a list's text under a subject name, the API serves it under that text's digest (404 where
 * none is filed, as GitHub answers), and `verify` passes a served bundle only for the list and name it was filed for.
 * Each bundle is a plain `{subject, sha256}` record standing in for a Sigstore bundle, whose real check
 * kit-sigstore.test.ts covers on a recorded one.
 */
export class FakeReleaseAttestations implements HttpClient {
  /** The requests sent, in order. */
  readonly requests: HttpRequest[] = [];
  private readonly filed = new Map<string, string[]>();

  /** Files an attestation of the list `text` under the subject `name`. */
  attest(text: string, name: string): this {
    const sha256 = clientFileHash(text);
    this.filed.set(sha256, [...(this.filed.get(sha256) ?? []), name]);
    return this;
  }

  async send(request: HttpRequest): Promise<HttpResult> {
    this.requests.push(request);
    const sha256 = request.method === 'GET' && request.url.startsWith(URL_PREFIX) ? request.url.slice(URL_PREFIX.length).replace(/\?.*$/u, '') : undefined;
    if (sha256 === undefined) return { kind: 'failed', reason: `no answer for ${request.method} ${request.url}` };
    const names = this.filed.get(sha256);
    if (names === undefined) return { kind: 'answered', status: 404, headers: {}, body: '{"message":"Not Found"}' };
    const attestations = names.map((subject) => ({ bundle: { subject, sha256 } }));
    return { kind: 'answered', status: 200, headers: {}, body: JSON.stringify({ attestations }) };
  }

  /** Passes a bundle filed for exactly this list's digest and subject name. */
  readonly verify: BundleVerifier = async (bundle, _signer, list) => {
    if (!isRecord(bundle) || bundle['sha256'] !== list.sha256) return { kind: 'failed', why: 'the bundle is for another digest' };
    if (bundle['subject'] !== list.name) return { kind: 'failed', why: `the bundle names ${String(bundle['subject'])}, not ${list.name}` };
    return { kind: 'verified', sha256: list.sha256 };
  };
}
