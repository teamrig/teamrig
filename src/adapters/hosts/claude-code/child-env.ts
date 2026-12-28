import type { ChildEnvironment } from '../../../plugin-api/index.ts';
import { AGENT_MARK, ENTRYPOINT, PROJECT_DIR, SESSION_ID, SESSION_KIND } from './session-variables.ts';
import { CONFIG_DIR, TEMP_DIR } from './paths.ts';

/**
 * Variables a running Claude Code session sets for its own tools. A terminal started from inside one (Konsole and
 * x-terminal-emulator inherit the starting process's environment) would pass them on, and the new session would look
 * nested inside the old one and could reach its messaging socket.
 */
const SESSION: readonly string[] = [
  AGENT_MARK,
  SESSION_ID,
  'CLAUDE_CODE_CHILD_SESSION',
  ENTRYPOINT,
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_PID',
  PROJECT_DIR,
];

/**
 * The session variables a parked step keeps on disk, so a nested `teamrig` in it still resolves its parker's tab:
 * none is a secret. The rest of `SESSION` stays off disk; the messaging token is a secret, and the step simply goes
 * without it and the socket.
 */
const PARKED: readonly string[] = [AGENT_MARK, SESSION_ID, ENTRYPOINT, PROJECT_DIR];

/** Claude Code's own login: a session is Claude Code, so it keeps these; no other program teamrig starts gets them. */
const LOGIN: readonly string[] = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'];

/**
 * Claude Code's modes: Code Mode (https://code.claude.com/docs/en/code-mode) is on for a session started with this
 * variable, and a session started in it resumes only with it set. A resumed or compacted session keeps the mode it
 * began in, whatever the resuming command's environment (T6500).
 */
const MODES: readonly string[] = ['CLAUDE_CODE_EXPERIMENTAL_CODE_MODE'];

/**
 * Claude Code sets `NO_COLOR=1` for what its PowerShell tool runs (Claude Code 2.1.353, Windows; its Bash tool sets
 * none), so a tab a session opens from that tool would start its AI CLI without color (T7479).
 */
const TOOL_OUTPUT: readonly string[] = ['NO_COLOR'];

/** The variables that move Claude Code's own folder and its temporary files. */
const FOLDERS: readonly string[] = [CONFIG_DIR, TEMP_DIR];

/** The kind of session a run is in. Its models and its title switch name the other variables teamrig reads. */
const READS: readonly string[] = [SESSION_KIND];

/** What a program started from a Claude Code session may inherit of the session's variables. */
export const CHILD_ENVIRONMENT: ChildEnvironment = { session: SESSION, parked: PARKED, login: LOGIN, toolOutput: TOOL_OUTPUT, modes: MODES, modesOnResume: 'kept', folders: FOLDERS, reads: READS };
