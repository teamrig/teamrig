import { githubVisibilityLookup } from "../adapters/connectors/github/visibility.js";
import { RepoTokens } from "../adapters/connectors/github/tokens.js";
/**
 * The public-text check's visibility lookup over the tracker host and the team's saved keys (#3599): only this folder
 * may reach an adapter, so the exec guard takes it from here; a second host is one more branch here. `env` is the one
 * gh runs with, so the keys are the ones `teamrig gh` picks.
 */
export function repoVisibilityLookup(store, env, http) {
    return githubVisibilityLookup(new RepoTokens(store, env), http);
}
/** The team's own repositories (`owner/name`), as its config lists them for the tracker host. */
export function teamReposOf(config) {
    return config.github.repos;
}
