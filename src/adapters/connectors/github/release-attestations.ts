import { isRecord, type HttpClient } from '../../../plugin-api/index.ts';

/**
 * A GitHub repository's release attestations, as `kit update` reads them (T6917): GitHub's attestations API serves the
 * Sigstore bundles filed under a digest anonymously, and a bundle the release workflow signed holds a Fulcio
 * certificate GitHub Actions' token was issued for. This file says the API's URL and headers and the signer policy
 * `gh attestation verify --repo --signer-workflow --source-ref --deny-self-hosted-runners` set; the Sigstore check
 * itself is the core's (src/kit/kit-sigstore.ts), which trusts this API for nothing but delivery.
 */

/** The OIDC issuer of GitHub Actions' workflow tokens, which Fulcio records in each certificate it issues them. */
export const GITHUB_ACTIONS_ISSUER = 'https://token.actions.githubusercontent.com';

/** Fulcio's Runner Environment for a run on a GitHub-hosted runner, the one value gh's --deny-self-hosted-runners lets by. */
export const GITHUB_HOSTED_RUNNER = 'github-hosted';

/** The headers the attestations API is asked with: its JSON and the API version this reader was written for. */
export const ATTESTATIONS_HEADERS: Readonly<Record<string, string>> = {
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
};

/** The workflow that signs a repository's releases: the repository's clone URL, the workflow's path in it and its ref. */
export interface ReleaseWorkflow {
  readonly repo: string;
  readonly workflow: string;
  readonly ref: string;
}

/** Who must have signed a release, in the terms of its Fulcio certificate (the core's SignerPolicy). */
export interface WorkflowSigner {
  readonly subjectAlternativeName: string;
  readonly issuer: string;
  readonly runnerEnvironment: string;
  readonly sourceRepositoryUri: string;
  readonly sourceRepositoryRef: string;
}

/** What the API answered for a digest (the core's AttestationRead). */
export type AttestationsAnswer =
  | { readonly kind: 'served'; readonly bundles: readonly unknown[]; readonly signer: WorkflowSigner }
  | { readonly kind: 'missing'; readonly where: string }
  | { readonly kind: 'failed'; readonly why: string };

/** The release attestations port: the bundles filed under a digest. */
export interface GithubReleaseAttestations {
  bundlesOf(sha256: string): Promise<AttestationsAnswer>;
}

/** The repository as `<owner>/<name>`, read from its clone URL; undefined for a URL of another shape. */
export function repositorySlugOf(url: string): string | undefined {
  const prefix = 'https://github.com/';
  if (!url.startsWith(prefix)) return undefined;
  const path = url.slice(prefix.length).replace(/\.git$/u, '');
  return /^[\w.-]+\/[\w.-]+$/u.test(path) ? path : undefined;
}

/**
 * The attestations API's list of what is filed under `sha256` in `slug`: 100 a page, far past the one or two a release
 * list gets, so one page holds them all.
 */
export function attestationsUrl(slug: string, sha256: string): string {
  return `https://api.github.com/repos/${slug}/attestations/sha256:${sha256}?per_page=100`;
}

/**
 * The certificate `workflow` at `ref` in `slug` gets: the workflow at that ref as its SAN, GitHub Actions as its
 * token's issuer, a GitHub-hosted runner, and this repository at that ref as the run's source.
 */
export function workflowSigner(slug: string, workflow: string, ref: string): WorkflowSigner {
  return {
    subjectAlternativeName: `https://github.com/${slug}/${workflow}@${ref}`,
    issuer: GITHUB_ACTIONS_ISSUER,
    runnerEnvironment: GITHUB_HOSTED_RUNNER,
    sourceRepositoryUri: `https://github.com/${slug}`,
    sourceRepositoryRef: ref,
  };
}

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

/** The attestations of `release`'s repository, read through `http` with no token. */
export function githubReleaseAttestations(http: HttpClient, release: ReleaseWorkflow): GithubReleaseAttestations {
  return {
    async bundlesOf(sha256) {
      const slug = repositorySlugOf(release.repo);
      if (slug === undefined) {
        return { kind: 'failed', why: `the release repository ${release.repo} is no GitHub repository an attestation can be read from` };
      }
      const answer = await http.send({ method: 'GET', url: attestationsUrl(slug, sha256), headers: ATTESTATIONS_HEADERS });
      if (answer.kind === 'failed') return { kind: 'failed', why: `the attestations API: ${answer.reason}` };
      if (answer.status === 404) return { kind: 'missing', where: slug };
      if (answer.status !== 200) return { kind: 'failed', why: `the attestations API answered HTTP ${String(answer.status)}` };
      const bundles = servedBundles(answer.body);
      if (bundles === undefined) return { kind: 'failed', why: "the attestations API's answer is no list of attestations" };
      return { kind: 'served', bundles, signer: workflowSigner(slug, release.workflow, release.ref) };
    },
  };
}
