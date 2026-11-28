/**
 * What the user is told of each way a Jira site signs in: the scopes a scoped API token needs, and the warnings a
 * classic token carries. The warnings are security's text (plain ASCII, so a Windows console shows them whole); they go
 * by the method the user saved in `connectors.jira.signIn`, never by a guess from the token, and nothing hides them.
 */

/** One call the connector signs, and the granular scopes Atlassian's Jira v3 OpenAPI spec lists for it. */
export interface ScopedCall {
  readonly call: string;
  readonly scopes: readonly string[];
}

/**
 * Each call the connector signs with a scoped token, and its scopes as the spec's `x-atlassian-oauth2-scopes` give
 * them (read 2026-11-28). Atlassian offers a scoped API token only granular scopes (the classic read:jira-work and
 * its kin are OAuth app scopes), and a granular token needs every scope its endpoint lists. The project read in
 * trust.ts goes unsigned, so it needs none. A new signed call brings its row here.
 */
export const SCOPED_CALLS: readonly ScopedCall[] = [
  { call: 'GET /myself', scopes: ['read:application-role:jira', 'read:group:jira', 'read:user:jira', 'read:avatar:jira'] },
  { call: 'POST /search/jql', scopes: ['read:issue-details:jira', 'read:field.default-value:jira', 'read:field.option:jira', 'read:field:jira', 'read:group:jira'] },
  {
    call: 'POST /issue/bulkfetch, GET /issue/{key}',
    scopes: ['read:issue-meta:jira', 'read:issue-security-level:jira', 'read:issue.vote:jira', 'read:issue.changelog:jira', 'read:avatar:jira', 'read:issue:jira', 'read:status:jira', 'read:user:jira', 'read:field-configuration:jira'],
  },
  { call: 'POST /issue', scopes: ['write:issue:jira', 'write:comment:jira', 'write:comment.property:jira', 'write:attachment:jira', 'read:issue:jira'] },
  { call: 'PUT /issue/{key}, PUT /issue/{key}/assignee', scopes: ['write:issue:jira'] },
  { call: 'GET /issue/{key}/transitions', scopes: ['read:issue.transition:jira', 'read:status:jira', 'read:field-configuration:jira'] },
  { call: 'POST /issue/{key}/transitions', scopes: ['write:issue:jira', 'write:issue.property:jira'] },
  { call: 'GET /issue/{key}/comment', scopes: ['read:comment:jira', 'read:comment.property:jira', 'read:group:jira', 'read:project:jira', 'read:project-role:jira', 'read:user:jira', 'read:avatar:jira'] },
  {
    call: 'POST /issue/{key}/comment',
    scopes: ['read:comment:jira', 'read:comment.property:jira', 'read:group:jira', 'read:project:jira', 'read:project-role:jira', 'read:user:jira', 'write:comment:jira', 'read:avatar:jira'],
  },
  { call: 'GET /user/assignable/search', scopes: ['read:issue:jira', 'read:project:jira', 'read:user:jira', 'read:application-role:jira', 'read:avatar:jira', 'read:group:jira'] },
  { call: 'GET /issue/createmeta/{key}/issuetypes', scopes: ['read:issue-meta:jira', 'read:avatar:jira', 'read:field-configuration:jira'] },
  { call: 'GET /issue/{key}/changelog', scopes: ['read:issue-meta:jira', 'read:avatar:jira', 'read:issue.changelog:jira'] },
];

/**
 * The scopes a scoped API token needs, the least the connector does with: the union of its signed calls' scopes,
 * sorted. It reads issues, their history and their people, and writes issues, comments and transitions.
 */
export const TOKEN_SCOPES: readonly string[] = [...new Set(SCOPED_CALLS.flatMap((row) => row.scopes))].sort();

/** Where an Atlassian account makes, lists and revokes its API tokens. */
export const API_TOKENS_PAGE = 'https://id.atlassian.com/manage-profile/security/api-tokens';

/** Said wherever the user is told how to save a classic token, before they make or paste it. */
export const CLASSIC_SAVE_WARNING =
  'WARNING: a classic Atlassian API token has no scopes. Anyone holding it acts as your whole Atlassian account, ' +
  'on every site and product that account opens (Jira, Confluence and the rest), with any admin rights it has, until ' +
  'the token expires or you revoke it. Safer: a scoped API token with only the scopes this connector lists, or OAuth. ' +
  'If you keep the classic token, give it the shortest expiry Atlassian allows you and revoke it when you stop: ' +
  API_TOKENS_PAGE;

/** Said on each run's sign-in line, the preview's among them, while the saved sign-in is a classic token. */
export const CLASSIC_RUN_WARNING =
  "Signed in with a classic (unscoped) Atlassian token: it can do anything your account can. A scoped token or OAuth limits it to this connector's scopes.";
