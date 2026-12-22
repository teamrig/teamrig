import { isRecord, type HttpClient } from '../../../plugin-api/index.ts';
import { NoAccessError, type RepoTokens } from './tokens.ts';

/**
 * What GitHub says of a repository's visibility, for the public-text check (#3599 slice 1): `unknown` for anything it
 * cannot trust, which the check counts as public. The lookup uses the key the team saved, never a prompt.
 */
export type GithubVisibility = 'public' | 'private' | 'unknown';

/** GitHub's REST address for a repository. */
export function repoUrlOf(repo: string): string {
  const [owner = '', name = ''] = repo.split('/');
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/**
 * Asks GitHub whether `repo` is private, with `key` when the team saved one for it or its owner, else without one (a
 * private repository then answers 404, which counts as public). Only an answer whose `private` field is a boolean
 * counts.
 */
export async function githubVisibility(http: HttpClient, repo: string, key: string | undefined): Promise<GithubVisibility> {
  const result = await http.send({
    method: 'GET',
    url: repoUrlOf(repo),
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'teamrig', 'x-github-api-version': '2022-11-28', ...(key === undefined ? {} : { authorization: `Bearer ${key}` }) },
  });
  if (result.kind !== 'answered' || result.status !== 200) {
    return 'unknown';
  }
  let body: unknown;
  try {
    body = JSON.parse(result.body);
  } catch {
    return 'unknown';
  }
  if (!isRecord(body) || typeof body['private'] !== 'boolean') {
    return 'unknown';
  }
  return body['private'] ? 'private' : 'public';
}

/** The lookup over the team's saved keys: a repository's own key, else its owner's, else none. */
export function githubVisibilityLookup(tokens: Pick<RepoTokens, 'accessFor'>, http: HttpClient): (repo: string) => Promise<GithubVisibility> {
  return async (repo) => {
    const access = await tokens.accessFor(repo);
    return await githubVisibility(http, repo, access instanceof NoAccessError ? undefined : access.env['GH_TOKEN']);
  };
}
