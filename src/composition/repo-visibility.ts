import { githubVisibilityLookup } from '../adapters/connectors/github/visibility.ts';
import { RepoTokens } from '../adapters/connectors/github/tokens.ts';
import type { HttpClient } from '../core/http.ts';
import type { CredentialStore, Env } from '../plugin-api/index.ts';
import type { VisibilityAnswer } from '../public-text/visibility.ts';

/**
 * The public-text check's visibility lookup over the tracker host and the team's saved keys (#3599): only this folder
 * may reach an adapter, so the exec guard takes it from here; a second host is one more branch here. `env` is the one
 * gh runs with, so the keys are the ones `teamrig gh` picks.
 */
export function repoVisibilityLookup(store: CredentialStore, env: Env, http: HttpClient): (repo: string) => Promise<VisibilityAnswer> {
  return githubVisibilityLookup(new RepoTokens(store, env), http);
}

/** The team's own repositories (`owner/name`), as its config lists them for the tracker host. */
export function teamReposOf(config: { readonly github: { readonly repos: readonly string[] } }): readonly string[] {
  return config.github.repos;
}
