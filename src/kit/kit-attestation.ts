import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { CLIENT_MANIFEST, clientFileHash } from '../exec/client-integrity.ts';
import type { KitRelease } from './kit-release.ts';
import type { AttestedList, BundleCheck, SignerPolicy } from './kit-sigstore.ts';

/**
 * The check `teamrig kit update` makes before it installs a release (T5278 design D, C3; T6917 without gh): the
 * release's integrity list, which holds the sha256 of every dist file, carries a build provenance attestation that the
 * release repository's release workflow signed on main, its one subject named by the release's tag. The release host's
 * adapter serves the bundles filed under the list's digest, with the signer policies they may meet; each is verified
 * here (kit-sigstore.ts) against the pinned Sigstore trusted root, so the host is trusted for nothing but delivery.
 */

/** The ref the release workflow runs on for a release. */
export const KIT_RELEASE_REF = 'refs/heads/main';

/** The subject name the release workflow attests a release's integrity list under. */
export function attestedListName(version: string): string {
  return `teamrig-v${version}.integrity.json`;
}

/**
 * What the release host answered for a digest: the bundles filed under it with the signer policies a bundle must meet
 * one of (the release repository under each name it had), none filed (`where` names where it looked), or why it could
 * not be read.
 */
export type AttestationRead =
  | { readonly kind: 'served'; readonly bundles: readonly unknown[]; readonly signers: readonly SignerPolicy[] }
  | { readonly kind: 'missing'; readonly where: string }
  | { readonly kind: 'failed'; readonly why: string };

/** The release host's attestations of the release repository, read anonymously; its adapter knows the host's API. */
export interface ReleaseAttestations {
  /** The attestation bundles filed under `sha256`. */
  bundlesOf(sha256: string): Promise<AttestationRead>;
}

/** Checks one bundle as the release host served it, for one of these signers and this list. */
export type BundleVerifier = (bundleJson: unknown, signers: readonly SignerPolicy[], list: AttestedList) => Promise<BundleCheck>;

/**
 * The verifier `kit update` runs: Sigstore's, against `trustedRoot` (the pinned one unless a spec names another). It
 * loads the Sigstore code and the pinned root only when a bundle is checked: every CLI start builds the runtime this
 * verifier is part of, hooks included, and loading Sigstore's packages there would cost each start ~0.1 s for a check
 * only `kit update` and `kit auto-install` make.
 */
export function sigstoreVerifier(trustedRoot?: unknown): BundleVerifier {
  return async (bundleJson, signers, list) => {
    const [{ verifyListBundle }, root] = await Promise.all([
      import('./kit-sigstore.ts'),
      trustedRoot === undefined ? import('./sigstore-trusted-root.ts').then((loaded) => loaded.SIGSTORE_TRUSTED_ROOT) : trustedRoot,
    ]);
    return verifyListBundle(bundleJson, root, signers, list);
  };
}

/** The ports the check takes: the release host's attestations, the files it reads the list from, and the verifier. */
export interface KitAttestationPorts {
  readonly attestations: ReleaseAttestations;
  readonly files: Pick<Files, 'read'>;
  readonly verify: BundleVerifier;
}

export type AttestationCheck = { readonly kind: 'verified'; readonly sha256: string } | { readonly kind: 'failed'; readonly why: string };

/**
 * Checks the attestation of the integrity list in `pluginRoot`, the clone of `release`. The list is hashed with LF
 * line ends, as the release workflow built it, so a checkout that wrote CRLF still hashes as the build did. Exactly one
 * served bundle must verify: two would leave which attestation stands unsaid, so more than one fails closed, as none
 * does.
 */
export async function checkAttestation(ports: KitAttestationPorts, release: KitRelease, pluginRoot: string): Promise<AttestationCheck> {
  const text = await ports.files.read(join(pluginRoot, CLIENT_MANIFEST));
  if (text === undefined) {
    return { kind: 'failed', why: `${release.tag} has no ${CLIENT_MANIFEST} to check the attestation of` };
  }
  const list: AttestedList = { name: attestedListName(release.version), sha256: clientFileHash(text) };
  const what = `${release.tag}'s integrity list (sha256 ${list.sha256})`;
  const read = await ports.attestations.bundlesOf(list.sha256);
  if (read.kind === 'failed') return { kind: 'failed', why: `${what}: ${read.why}` };
  if (read.kind === 'missing') return { kind: 'failed', why: `${what} has no attestation in ${read.where}` };
  const checks = await Promise.all(read.bundles.map((bundle) => ports.verify(bundle, read.signers, list)));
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
