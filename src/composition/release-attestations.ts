import { githubReleaseAttestations } from '../adapters/connectors/github/release-attestations.ts';
import type { HttpClient } from '../core/http.ts';
import { KIT_RELEASE_REF, type ReleaseAttestations } from '../kit/kit-attestation.ts';

/** The workflow that signs each release's attestation, as a path in the release repository. */
export const KIT_RELEASE_WORKFLOW = '.github/workflows/release.yml';

/**
 * The release repository's names, in the order its attestations are asked: the one it has (the clone URL's,
 * KIT_RELEASE_REPO), then the one it is to be renamed to (T7201). A kit made before the rename reads this list, so it
 * must hold the new name before the rename happens, or that kit refuses every release after it.
 */
export const KIT_RELEASE_NAMES: readonly string[] = ['teamrig/teamrig', 'teamrig/core'];

/**
 * The release repository's numeric ID on GitHub, which every release certificate names (Fulcio's Source Repository
 * Identifier). A rename keeps it, and a repository made later under an old name gets another one.
 */
export const KIT_RELEASE_REPOSITORY_ID = '1418698311';

/**
 * Where `kit update` reads a release's attestations: teamrig's own release repository is on GitHub, so its adapter
 * reads them, held to the release workflow on main of that one repository under any of its names. Apart from
 * adapters.ts, as no team picks this host: it is where teamrig itself is released.
 */
export function kitReleaseAttestations(http: HttpClient): ReleaseAttestations {
  return githubReleaseAttestations(http, { names: KIT_RELEASE_NAMES, repositoryId: KIT_RELEASE_REPOSITORY_ID, workflow: KIT_RELEASE_WORKFLOW, ref: KIT_RELEASE_REF });
}
