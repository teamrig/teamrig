import type { ChildEnvironment } from '../../../plugin-api/index.ts';

/**
 * The environment variable `agy` sets in both its hooks and its tool commands to identify the active conversation.
 * Must stay aligned with `declaration.sessionVariables.marks`.
 */
export const AGENT_MARK = 'ANTIGRAVITY_CONVERSATION_ID';

/**
 * Variables an Antigravity CLI session sets for its tool commands (observed in clean-env standalone `agy` runs).
 * A new session or queued step started from inside one must not inherit them: it would carry its starter's
 * conversation id, CSRF token, or local language-server address.
 */
const SESSION: readonly string[] = [
  AGENT_MARK,
  'ANTIGRAVITY_AGENT',
  'ANTIGRAVITY_AGENTAPI_EXE',
  'ANTIGRAVITY_APP_DATA_DIR',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_LS_VERSION',
  'ANTIGRAVITY_PROJECT_ID',
  'ANTIGRAVITY_SOURCE_METADATA',
  'ANTIGRAVITY_TRAJECTORY_ID',
];

/** A parked step keeps only the conversation id so a nested `teamrig` resolves its parker's tab; an id is no secret. */
const PARKED: readonly string[] = [AGENT_MARK];

/** Antigravity CLI authenticates via its own OAuth/session credentials rather than a shell API key variable. */
const LOGIN: readonly string[] = [];

/** What a program started from an Antigravity CLI session may inherit of the session's variables. */
export const CHILD_ENVIRONMENT: ChildEnvironment = { session: SESSION, parked: PARKED, login: LOGIN };
