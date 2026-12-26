import { unsupported } from "../../../plugin-api/index.js";
import { CHILD_ENVIRONMENT } from "./child-env.js";
import { declaration } from "./declaration.js";
import { launchArgs, PROGRAM } from "./launch-args.js";
import { backgroundJobSession, isForkOf, sessionPlaceOf } from "./session-command-lines.js";
import { isOpenCodeSessionProcess } from "./session-process.js";
import { SESSION_ID } from "./session-variables.js";
/** OpenCode's wake through the server API is not built yet; it belongs to the wakes and errors slice. */
const NO_WAKE = unsupported("OpenCode's wake through the server API is not built yet");
/** The variable's value trimmed, or undefined when it is unset or blank: a blank one tells nothing. */
function told(env, name) {
    const value = env[name]?.trim();
    return value ? value : undefined;
}
/**
 * OpenCode's sessions, in the environment of one run. The shell its tools run in carries `OPENCODE_SESSION_ID`,
 * matching the id its hooks receive; OpenCode tells no start folder, start word, kind or forced effort there, so
 * those stay undefined.
 */
export function sessionLauncher(env) {
    return {
        programName: declaration.name,
        program: PROGRAM,
        // The launcher loads no plugin folder in OpenCode: a team naming one is refused before OpenCode starts.
        pluginManifest: undefined,
        launchArgs,
        variables: declaration.sessionVariables,
        childEnv: CHILD_ENVIRONMENT,
        identity: () => ({
            projectDir: undefined,
            startedAs: undefined,
            sessionKind: undefined,
            sessionId: told(env, SESSION_ID),
            forcedEffort: undefined,
        }),
        isSessionProcess: isOpenCodeSessionProcess,
        isForkOf,
        backgroundJobSession,
        sessionPlaceOf,
        wake: NO_WAKE,
    };
}
