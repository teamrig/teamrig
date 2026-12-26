import type { ChildEnvironment } from '../../../plugin-api/index.ts';

/**
 * Variables OpenCode sets for its shell tools, as the live 2.5.1 read showed: a session or step started from one
 * must not inherit them, or it would look nested in its starter's session. None is a secret.
 */
const SESSION: readonly string[] = ['OPENCODE', 'OPENCODE_SESSION_ID', 'OPENCODE_TERMINAL', 'AGENT', 'AI_AGENT'];

/**
 * A parked step keeps the session id, so a nested teamrig still knows the session it belongs to. The mark, OPENCODE,
 * is not listed: teamrig parks every shipped host's declared marks itself. AI_AGENT is no mark, as other tools set it.
 */
const PARKED: readonly string[] = ['OPENCODE_SESSION_ID', 'AI_AGENT'];

/** OpenCode keeps its login in its own auth file, so it sets no login variable of its own. */
const LOGIN: readonly string[] = [];

/** The variables that move OpenCode's config folder and name its config file, which teamrig reads to find them. */
const READS: readonly string[] = ['OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'];

/** What a program started from an OpenCode session may inherit of the session's variables. */
export const CHILD_ENVIRONMENT: ChildEnvironment = { session: SESSION, parked: PARKED, login: LOGIN, reads: READS };
