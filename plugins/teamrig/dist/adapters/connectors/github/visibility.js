import { isRecord } from "../../../plugin-api/index.js";
import { NoAccessError } from "./tokens.js";
/** GitHub's REST address for a repository. */
export function repoUrlOf(repo) {
    const [owner = '', name = ''] = repo.split('/');
    return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}
/**
 * Asks GitHub whether `repo` is private, with `key` when the team saved one for it or its owner, else without one (a
 * private repository then answers 404, which counts as public). Only an answer whose `private` field is a boolean
 * counts.
 */
export async function githubVisibility(http, repo, key) {
    const result = await http.send({
        method: 'GET',
        url: repoUrlOf(repo),
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'teamrig', 'x-github-api-version': '2022-11-28', ...(key === undefined ? {} : { authorization: `Bearer ${key}` }) },
    });
    if (result.kind !== 'answered' || result.status !== 200) {
        return 'unknown';
    }
    let body;
    try {
        body = JSON.parse(result.body);
    }
    catch {
        return 'unknown';
    }
    if (!isRecord(body) || typeof body['private'] !== 'boolean') {
        return 'unknown';
    }
    return body['private'] ? 'private' : 'public';
}
/** The lookup over the team's saved keys: a repository's own key, else its owner's, else none. */
export function githubVisibilityLookup(tokens, http) {
    return async (repo) => {
        const access = await tokens.accessFor(repo);
        return await githubVisibility(http, repo, access instanceof NoAccessError ? undefined : access.env['GH_TOKEN']);
    };
}
