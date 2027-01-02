import { CREDENTIAL_QUIT, credentialAnswer, type CredentialAsk, type HelperScope, type HelperSkip, type HttpClient } from '../../../plugin-api/index.ts';
import { NoAccessError, type RepoTokens } from './tokens.ts';

/** The user name GitHub takes with a token as the password over https. */
export const GITHUB_GIT_USER = 'x-access-token';

/** The host the saved keys are for; git asks with the URL's host, compared whole, never as a suffix. */
const GITHUB_HOST = 'github.com';

/** A GitHub owner: letters, digits and `-`. */
const OWNER = /^[A-Za-z0-9-]+$/u;
/** A GitHub repository name: letters, digits, `.`, `_` and `-`, and never only dots. */
const NAME = /^[\w.-]+$/u;

/** What the helper writes back to git, and the line it says on stderr when it gives no key. */
export interface GitAnswer {
  readonly stdout: string;
  readonly note: string | undefined;
}

/**
 * The `owner/name` git sent as the URL's path: a trailing `/` and `.git` dropped, the owner in lowercase; undefined
 * for any other path (more or fewer parts, `..`, percent-encoding).
 */
export function repoOfGitPath(path: string): { readonly owner: string; readonly name: string } | undefined {
  const bare = path.replace(/\/$/u, '').replace(/\.git$/u, '');
  const parts = bare.split('/');
  if (parts.length !== 2) {
    return undefined;
  }
  const [owner, name] = parts;
  if (owner === undefined || name === undefined || !OWNER.test(owner) || !NAME.test(name) || /^\.+$/u.test(name)) {
    return undefined;
  }
  return { owner: owner.toLowerCase(), name };
}

/**
 * The answer to git's `get`: the key saved for the repository itself, else for its owner, only for `https` to
 * github.com itself with the repository's path (`credential.useHttpPath`) and no user name in the URL. Anything else,
 * no key saved, or a key the store could not read, answers `quit=1`: no key, and no later helper or prompt asked for
 * one, so neither a wider key nor the machine's own login stands in.
 */
export async function githubGitAnswer(ask: CredentialAsk, keys: Pick<RepoTokens, 'accessFor'>): Promise<GitAnswer> {
  if (ask.protocol !== 'https') {
    return quit(`teamrig answers https only, not ${ask.protocol ?? 'no protocol'}`);
  }
  if (ask.host?.toLowerCase() !== GITHUB_HOST) {
    return quit(`the saved keys are for ${GITHUB_HOST}, not ${ask.host ?? 'no host'}`);
  }
  if (ask.username !== undefined) {
    return quit('the URL names a user; give it as https://github.com/<owner>/<name>');
  }
  if (ask.path === undefined) {
    return quit('git sent no repository path: set credential.https://github.com.useHttpPath true');
  }
  const repo = repoOfGitPath(ask.path);
  if (repo === undefined) {
    return quit(`git asked for ${ask.path}, which is no <owner>/<name> repository path`);
  }
  const access = await keys.accessFor(`${repo.owner}/${repo.name}`);
  if (access instanceof NoAccessError) {
    return quit(access.message);
  }
  const key = access.env['GH_TOKEN'];
  const answer = key === undefined ? undefined : credentialAnswer(GITHUB_GIT_USER, key);
  return answer === undefined ? quit(`the key saved as ${access.credential} is no single line of text: save it again with: ${access.save}`) : { stdout: answer, note: undefined };
}

/**
 * Whether a key may push to a repository: `can`, `cannot` (GitHub refused it), or
 * `unknown` (no answer teamrig can read as either). `why` never holds the key.
 */
export type PushRights = { readonly kind: 'can' } | { readonly kind: 'cannot' | 'unknown'; readonly why: string };

/**
 * Asks GitHub what it answers git's own first push request with this key: the ref list
 * of `git-receive-pack` (`GET /<owner>/<name>.git/info/refs?service=git-receive-pack`), which GitHub gives only to a key
 * that may write the repository's contents. A fine-grained key with no Contents write, a key for other repositories, or
 * a stale one is refused there (401, 403 or 404) as its push would be. Any other answer, or none, is `unknown`.
 */
export async function githubPushRights(http: HttpClient, repo: { readonly owner: string; readonly name: string }, key: string): Promise<PushRights> {
  const where = `${repo.owner}/${repo.name}`;
  const result = await http.send({
    method: 'GET',
    url: `https://${GITHUB_HOST}/${where}.git/info/refs?service=git-receive-pack`,
    headers: { authorization: `Basic ${Buffer.from(`${GITHUB_GIT_USER}:${key}`, 'utf8').toString('base64')}`, 'user-agent': 'git/2 (teamrig)' },
  });
  if (result.kind === 'failed') {
    return { kind: 'unknown', why: `GitHub's push check got no answer: ${result.reason}` };
  }
  if (result.status === 401 || result.status === 403 || result.status === 404) {
    return { kind: 'cannot', why: `GitHub refused git's push request to ${where} with it (HTTP ${result.status})` };
  }
  const advertised = result.status === 200 && (result.headers['content-type'] ?? '').startsWith('application/x-git-receive-pack-advertisement');
  return advertised ? { kind: 'can' } : { kind: 'unknown', why: `GitHub answered git's push request to ${where} with HTTP ${result.status} and no ref list` };
}

/**
 * Where teamrig's git helper answers for a remote URL: `https://github.com`, when the URL is https to github.com itself
 * (no user, password or port), names an `<owner>/<name>` repository, and the store holds a key for it or its owner.
 * Any other URL, or a repository with no key, is skipped, so git there keeps the helper it had: wiring a helper that
 * could only answer `quit=1` would break a push that works today.
 *
 * So is a repository the key cannot push to, or one teamrig cannot tell it can
 * ({@link githubPushRights}): the helper is git's only one for every worktree of the repository, so a key saved for a
 * narrower use (pull requests alone, say) would turn every push there into a 403.
 */
export async function githubHelperScope(remoteUrl: string, keys: Pick<RepoTokens, 'accessFor'>, http: HttpClient): Promise<HelperScope | HelperSkip> {
  // The raw prefix too: URL drops a default `:443`, which git would still send as the host, so the helper would quit there.
  const url = URL.canParse(remoteUrl) && remoteUrl.toLowerCase().startsWith(`https://${GITHUB_HOST}/`) ? new URL(remoteUrl) : undefined;
  if (url === undefined || url.protocol !== 'https:' || url.hostname !== GITHUB_HOST || url.port !== '' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return { skip: `${originName(remoteUrl)} is no https://${GITHUB_HOST}/<owner>/<name> URL free of a login, port, query or fragment` };
  }
  const repo = repoOfGitPath(url.pathname.slice(1));
  if (repo === undefined) {
    return { skip: `${originName(remoteUrl)} names no <owner>/<name> repository` };
  }
  const access = await keys.accessFor(`${repo.owner}/${repo.name}`);
  if (access instanceof NoAccessError) {
    return { skip: access.message };
  }
  const key = access.env['GH_TOKEN'];
  if (key === undefined) {
    return { skip: `the key saved as ${access.credential} could not be read` };
  }
  const rights = await githubPushRights(http, repo, key);
  switch (rights.kind) {
    case 'can':
      return { urlPrefix: `https://${GITHUB_HOST}`, owner: repo.owner };
    case 'cannot':
      return {
        skip:
          `the key saved as ${access.credential} cannot push to ${repo.owner}/${repo.name} (${rights.why}); ` +
          `teamrig wires its helper only for a key with Contents read and write there. If git here already takes that key, ` +
          `remove it with git config --local --remove-section credential.https://${GITHUB_HOST}`,
      };
    case 'unknown':
      return { skip: `teamrig could not tell whether the key saved as ${access.credential} can push to ${repo.owner}/${repo.name} (${rights.why}); the next worktree add or merge asks again` };
  }
}

/**
 * The origin as a skip text may name it: these texts reach the terminal and a detached step's log file, and an origin
 * can hold a login. So only its scheme, host and path are named, and an origin that is no URL with a host, or still
 * holds an `@` (a login cut by an unencoded `/`), is not quoted at all.
 */
function originName(remoteUrl: string): string {
  const url = URL.canParse(remoteUrl) ? new URL(remoteUrl) : undefined;
  if (url === undefined || url.host === '' || url.pathname.includes('@')) {
    return 'origin (not shown, as it may hold a login)';
  }
  return `origin ${url.protocol}//${url.host}${url.pathname}`;
}

function quit(why: string): GitAnswer {
  return { stdout: CREDENTIAL_QUIT, note: `teamrig git-credential: no key given: ${why}` };
}
