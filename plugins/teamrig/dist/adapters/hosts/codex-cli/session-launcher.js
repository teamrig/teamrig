import { CHILD_ENVIRONMENT } from "./child-env.js";
import { codexConfigEffort } from "./config-effort.js";
import { codexConfigPins } from "./config-pins.js";
import { declaration } from "./declaration.js";
import { launchArgs, PROGRAM, RESTRICTIONS } from "./launch-args.js";
import { backgroundJobSession, isForkOf, sessionPlaceOf } from "./session-command-lines.js";
import { projectLoosening } from "./project-config.js";
import { isCodexSessionProcess } from "./session-process.js";
import { newestRestriction } from "./turn-context.js";
import { AGENT_MARK } from "./session-variables.js";
import { CODEX_WAKE } from "./wake.js";
import { codexWindowsSandbox } from "./windows-sandbox.js";
/** The variable's value trimmed, or undefined when it is unset or blank: a blank one tells nothing. */
function told(env, name) {
    const value = env[name]?.trim();
    return value ? value : undefined;
}
/**
 * Codex CLI's sessions, in the environment of one run. Codex tells what its shell tool runs only the conversation's
 * id, its mark, which is the session's id here. It tells no start folder, start word, kind or forced effort in the
 * environment, so those stay undefined.
 */
export function sessionLauncher(env, platform) {
    return {
        programName: declaration.name,
        program: PROGRAM,
        // Codex loads no plugin folder: a team naming one is refused before Codex starts.
        pluginManifest: undefined,
        launchArgs,
        restrictions: RESTRICTIONS,
        projectLoosening: projectLoosening(env, platform),
        configEffort: codexConfigEffort(env, platform),
        configPins: codexConfigPins(env, platform),
        ...(platform === 'win32' ? { sandboxSetup: codexWindowsSandbox(env) } : {}),
        variables: declaration.sessionVariables,
        childEnv: CHILD_ENVIRONMENT,
        identity: () => ({
            projectDir: undefined,
            startedAs: undefined,
            sessionKind: undefined,
            sessionId: told(env, AGENT_MARK),
            forcedEffort: undefined,
        }),
        isSessionProcess: isCodexSessionProcess,
        isForkOf,
        backgroundJobSession,
        sessionPlaceOf,
        wake: CODEX_WAKE,
        restrictionReading: newestRestriction,
    };
}
