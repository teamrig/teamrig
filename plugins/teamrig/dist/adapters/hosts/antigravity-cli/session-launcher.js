import { unsupported } from "../../../plugin-api/index.js";
import { AGENT_MARK, CHILD_ENVIRONMENT } from "./child-env.js";
import { declaration } from "./declaration.js";
import { launchArgs, PROGRAM, RESTRICTIONS } from "./launch-args.js";
import { backgroundJobSession, isAntigravitySessionProcess, isForkOf, sessionPlaceOf } from "./session-process.js";
/** The variable's value trimmed, or undefined when it is unset or blank: a blank one tells nothing. */
function told(env, name) {
    const value = env[name]?.trim();
    return value ? value : undefined;
}
/**
 * Antigravity CLI's sessions, in the environment of one run. Standalone `agy` tells what its hooks and tools run only
 * the conversation's id (`ANTIGRAVITY_CONVERSATION_ID`), its session mark, which is the session's id here. It tells no
 * start folder, start word, kind, or forced effort in the environment, so those stay undefined.
 */
export function antigravitySessionLauncher(env) {
    return {
        programName: declaration.name,
        program: PROGRAM,
        // Antigravity CLI loads no plugin folder: a team naming one is refused before it starts.
        pluginManifest: undefined,
        launchArgs,
        restrictions: RESTRICTIONS,
        variables: declaration.sessionVariables,
        childEnv: CHILD_ENVIRONMENT,
        identity: () => ({
            projectDir: undefined,
            startedAs: undefined,
            sessionKind: undefined,
            sessionId: told(env, AGENT_MARK),
            forcedEffort: undefined,
        }),
        isSessionProcess: isAntigravitySessionProcess,
        isForkOf,
        backgroundJobSession,
        sessionPlaceOf,
        wake: unsupported('Antigravity CLI has no wake command to send a prompt to a running session'),
    };
}
