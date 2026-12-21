import type { SessionVariables } from '../../../plugin-api/index.ts';

/** OpenCode sets it to `opencode` in the shell its tools run in and in nothing the person starts. */
export const AGENT_MARK = 'AI_AGENT';

/** The session id OpenCode puts in the shell its tools run in, matching the id its hooks receive. */
export const SESSION_ID = 'OPENCODE_SESSION_ID';

/** What OpenCode tells a run about its session by: its mark and its session id. */
export const SESSION_VARIABLES: SessionVariables = { marks: [AGENT_MARK], identity: [SESSION_ID] };
