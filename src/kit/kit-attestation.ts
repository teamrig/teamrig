import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isRecord } from '../core/guards.ts';
import type { HttpClient } from '../core/http.ts';
import { CLIENT_MANIFEST, clientFileHash } from '../exec/client-integrity.ts';
import { KIT_RELEASE_REPO, type KitRelease } from './kit-release.ts';
import type { AttestedList, BundleCheck, ReleaseSigner } from './kit-sigstore.ts';

/**
 * The check `teamrig kit update` makes before it installs a release (T5278 design D, C3; T6917 without gh): the
 * release's integrity list, which holds the sha256 of every dist file, carries a build provenance attestation that this
 * repository's release workflow signed on main, its one subject named by the release's tag. GitHub's attestations API
 * serves the bundles filed under the list's digest, anonymously; each is verified here (kit-sigstore.ts) against the
 * pinned Sigstore trusted root, so the API is trusted for nothing but delivery.
 */

/** The workflow that signs each release's attestation, as a path in the release repository. */
export const KIT_RELEASE_WORKFLOW = '.github/workflows/release.yml';

/** The ref the release workflow runs on for a release. */
export const KIT_RELEASE_REF = 'refs/heads/main';

/** The release repository as `<owner>/<name>`, read from its clone URL; undefined for a URL of another shape. */
export function releaseSlugOf(url: string): string | undefined {
  const prefix = 'https://github.com/';
  if (!url.startsWith(prefix)) return undefined;
  const path = url.slice(prefix.length).replace(/\.git$/u, '');
  return /^[\w.-]+\/[\w.-]+$/u.test(path) ? path : undefined;
}

/** The subject name the release workflow attests a release's integrity list under. */
export function attestedListName(version: string): string {
  return `teamrig-v${version}.integrity.json`;
}

/**
 * The attestations API's list of what is filed under `sha256` in `slug`: 100 a page, far past the one or two a release
 * list gets, so one page holds them all.
 */
export function attestationsUrl(slug: string, sha256: string): string {
  return `https://api.github.com/repos/${slug}/attestations/sha256:${sha256}?per_page=100`;
}

/** The headers the attestations API is asked with: its JSON and the API version this reader was written for. */
export const ATTESTATIONS_HEADERS: Readonly<Record<string, string>> = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
};

/** Checks one bundle as the attestations API served it, for this signer and list. */
export type BundleVerifier = (bundleJson: unknown, signer: ReleaseSigner, list: AttestedList) => Promise<BundleCheck>;

/**
 * The verifier `kit update` runs: Sigstore's, against `trustedRoot` (the pinned one unless a spec names another). It
 * loads the Sigstore code and the pinned root only when a bundle is checked: every CLI start builds the runtime this
 * verifier is part of, hooks included, and loading Sigstore's packages there would cost each start ~0.1 s for a check
 * only `kit update` and `kit auto-install` make.
 */
export function sigstoreVerifier(trustedRoot?: unknown): BundleVerifier {
  return async (bundleJson, signer, list) => {
    const [{ verifyListBundle }, root] = await Promise.all([
      import('./kit-sigstore.ts'),
      trustedRoot === undefined ? import('./sigstore-trusted-root.ts').then((loaded) => loaded.SIGSTORE_TRUSTED_ROOT) : trustedRoot,
    ]);
    return verifyListBundle(bundleJson, root, signer, list);
  };
}

/** The ports the check takes: the HTTP client that reaches the API, the files it reads the list from, and the verifier. */
export interface KitAttestationPorts {
  readonly http: HttpClient;
  readonly files: Pick<Files, 'read'>;
  readonly verify: BundleVerifier;
}

export type AttestationCheck = { readonly kind: 'verified'; readonly sha256: string } | { readonly kind: 'failed'; readonly why: string };

/** Each `bundle` of the API's answer; undefined when the text is no `{attestations: [...]}` object. */
export function servedBundles(text: string): readonly unknown[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const listed = isRecord(value) ? value['attestations'] : undefined;
  if (!Array.isArray(listed)) return undefined;
  return listed.flatMap((entry: unknown) => (isRecord(entry) && entry['bundle'] !== undefined ? [entry['bundle']] : []));
}

/**
 * Checks the attestation of the integrity list in `pluginRoot`, the clone of `release`. The list is hashed with LF
 * line ends, as the release workflow built it, so a checkout that wrote CRLF still hashes as the build did. Exactly one
 * served bundle must verify: two would leave which attestation stands unsaid, so more than one fails closed, as none
 * does.
 */
export async function checkAttestation(ports: KitAttestationPorts, release: KitRelease, pluginRoot: string): Promise<AttestationCheck> {
  const slug = releaseSlugOf(KIT_RELEASE_REPO);
  if (slug === undefined) {
    return { kind: 'failed', why: `the release repository ${KIT_RELEASE_REPO} is no GitHub repository an attestation can be read from` };
  }
  const text = await ports.files.read(join(pluginRoot, CLIENT_MANIFEST));
  if (text === undefined) {
    return { kind: 'failed', why: `${release.tag} has no ${CLIENT_MANIFEST} to check the attestation of` };
  }
  const list: AttestedList = { name: attestedListName(release.version), sha256: clientFileHash(text) };
  const what = `${release.tag}'s integrity list (sha256 ${list.sha256})`;
  const answer = await ports.http.send({ method: 'GET', url: attestationsUrl(slug, list.sha256), headers: ATTESTATIONS_HEADERS });
  if (answer.kind === 'failed') return { kind: 'failed', why: `${what}: the attestations API: ${answer.reason}` };
  if (answer.status === 404) return { kind: 'failed', why: `${what} has no attestation in ${slug}` };
  if (answer.status !== 200) return { kind: 'failed', why: `${what}: the attestations API answered HTTP ${String(answer.status)}` };
  const bundles = servedBundles(answer.body);
  if (bundles === undefined) return { kind: 'failed', why: `${what}: the attestations API's answer is no list of attestations` };
  const signer: ReleaseSigner = { slug, workflow: KIT_RELEASE_WORKFLOW, ref: KIT_RELEASE_REF };
  const checks = await Promise.all(bundles.map((bundle) => ports.verify(bundle, signer, list)));
  const verified = checks.filter((check) => check.kind === 'verified').length;
  if (verified === 1) return { kind: 'verified', sha256: list.sha256 };
  if (verified > 1) {
    return { kind: 'failed', why: `${what} has ${String(verified)} verified attestations, not exactly one, so which one stands stays unsaid` };
  }
  const whys = checks.flatMap((check) => (check.kind === 'failed' ? [check.why] : []));
  return {
    kind: 'failed',
    why: `${what} has no attestation the release workflow signed on ${KIT_RELEASE_REF} for ${list.name}${whys.length === 0 ? '' : `: ${whys.join('; ')}`}`,
  };
}
