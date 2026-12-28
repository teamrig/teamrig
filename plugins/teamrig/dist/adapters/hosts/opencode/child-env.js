/**
 * Variables OpenCode sets for its shell tools, as the live 2.5.1 read showed: a session or step started from one
 * must not inherit them, or it would look nested in its starter's session. None is a secret.
 */
const SESSION = ['OPENCODE', 'OPENCODE_SESSION_ID', 'OPENCODE_TERMINAL', 'AGENT', 'AI_AGENT'];
/** A parked step keeps the session id and mark, so a nested teamrig still knows the session it belongs to. */
const PARKED = ['OPENCODE_SESSION_ID', 'AI_AGENT'];
/** OpenCode keeps its login in its own auth file, so it sets no login variable of its own. */
const LOGIN = [];
/** The variables that move OpenCode's config folder and name its config file, which teamrig reads to find them. */
const READS = ['OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG'];
/** What a program started from an OpenCode session may inherit of the session's variables. */
export const CHILD_ENVIRONMENT = { session: SESSION, parked: PARKED, login: LOGIN, reads: READS };
