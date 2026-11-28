/**
 * What the user is told of each way a Jira site signs in: the scopes a scoped API token needs, and the warnings a
 * classic token carries. The warnings are security's text (plain ASCII, so a Windows console shows them whole); they go
 * by the method the user saved in `connectors.jira.signIn`, never by a guess from the token, and nothing hides them.
 */

/**
 * The scopes a scoped API token needs, the least the connector does with: it reads issues, their history and their
 * people, and writes issues, comments and transitions. Atlassian offers a scoped API token only granular scopes (the
 * classic read:jira-work and its kin are OAuth app scopes), and a granular token needs every scope an endpoint lists,
 * so this is the union of the `x-atlassian-oauth2-scopes` the Jira v3 OpenAPI spec gives the endpoints the tracker
 * and trust reads call (read 2026-11-28). A new endpoint brings its own scopes here.
 */
export const TOKEN_SCOPES = [
  'read:application-role:jira',
  'read:audit-log:jira',
  'read:avatar:jira',
  'read:comment:jira',
  'read:comment.property:jira',
  'read:field:jira',
  'read:field-configuration:jira',
  'read:field.default-value:jira',
  'read:field.option:jira',
  'read:group:jira',
  'read:issue:jira',
  'read:issue-details:jira',
  'read:issue-meta:jira',
  'read:issue-security-level:jira',
  'read:issue-type:jira',
  'read:issue-type-hierarchy:jira',
  'read:issue.changelog:jira',
  'read:issue.transition:jira',
  'read:issue.vote:jira',
  'read:project:jira',
  'read:project-category:jira',
  'read:project-role:jira',
  'read:project-version:jira',
  'read:project.component:jira',
  'read:project.property:jira',
  'read:status:jira',
  'read:user:jira',
  'write:attachment:jira',
  'write:comment:jira',
  'write:comment.property:jira',
  'write:issue:jira',
  'write:issue.property:jira',
] as const;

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
