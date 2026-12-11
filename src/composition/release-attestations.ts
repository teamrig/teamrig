import { githubReleaseAttestations } from '../adapters/connectors/github/release-attestations.ts';
import type { HttpClient } from '../core/http.ts';
import { KIT_RELEASE_REF, type ReleaseAttestations } from '../kit/kit-attestation.ts';
import { KIT_RELEASE_REPO } from '../kit/kit-release.ts';

/** The workflow that signs each release's attestation, as a path in the release repository. */
export const KIT_RELEASE_WORKFLOW = '.github/workflows/release.yml';

/**
 * Where `kit update` reads a release's attestations: teamrig's own release repository is on GitHub, so its adapter
 * reads them, held to the release workflow on main. Apart from adapters.ts, as no team picks this host: it is where
 * teamrig itself is released.
 */
export function kitReleaseAttestations(http: HttpClient): ReleaseAttestations {
  return githubReleaseAttestations(http, { repo: KIT_RELEASE_REPO, workflow: KIT_RELEASE_WORKFLOW, ref: KIT_RELEASE_REF });
}
