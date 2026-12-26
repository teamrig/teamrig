import { unsupported, type HostDeps, type SessionLauncher } from '../../../plugin-api/index.ts';
import { CHILD_ENVIRONMENT } from './child-env.ts';
import { declaration } from './declaration.ts';
import { launchArgs, PLUGIN_MANIFEST, PROGRAM } from './launch-args.ts';
import { backgroundJobSession, isForkOf } from './session-command-lines.ts';
import { sessionPlaceOf } from './session-place.ts';
import { isSessionProcess } from './session-process.ts';
import { ENTRYPOINT, PROJECT_DIR, SESSION_ID, SESSION_VARIABLES } from './session-variables.ts';

/** `bg` for a background session; unset for any other. */
const SESSION_KIND = 'CLAUDE_CODE_SESSION_KIND';
/** Forces one effort level on every session Claude Code starts, whatever the session picked. */
const EFFORT_LEVEL = 'CLAUDE_CODE_EFFORT_LEVEL';
/** Claude Code has no command that hands a running session a prompt: the teamrig mod in its tab submits a wake. */
const NO_WAKE = unsupported("Claude Code's tab submits a wake through the teamrig mod");

/** The variable's value trimmed, or undefined when it is unset or blank: a blank one tells nothing. */
function told(env: HostDeps['env'], name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

/** Claude Code's sessions, in the environment of one run. */
export function sessionLauncher(env: HostDeps['env']): SessionLauncher {
  return {
    programName: declaration.name,
    program: PROGRAM,
    pluginManifest: PLUGIN_MANIFEST,
    launchArgs,
    variables: SESSION_VARIABLES,
    childEnv: CHILD_ENVIRONMENT,
    identity: () => ({
      projectDir: told(env, PROJECT_DIR),
      startedAs: told(env, ENTRYPOINT),
      sessionKind: told(env, SESSION_KIND),
      sessionId: told(env, SESSION_ID),
      forcedEffort: told(env, EFFORT_LEVEL),
    }),
    isSessionProcess,
    isForkOf,
    backgroundJobSession,
    sessionPlaceOf,
    wake: NO_WAKE,
  };
}
