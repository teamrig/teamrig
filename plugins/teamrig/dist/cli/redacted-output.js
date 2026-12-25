import { ENV } from "../core/home.js";
import { secretGuardOf, secretPatternsOf } from "../hooks/secret-guard.js";
import { redactedLine, redactorOf, rotationText, rotatorOf } from "../hooks/secret-redact.js";
import { secretRulesOf } from "../secret-guard/rules.js";
import { fileRotations } from "./commands/secret-rotation.js";
import { secretFilesOf } from "./secret-files.js";
function writeOutput(runtime, text) {
    if (text === '') {
        return;
    }
    runtime.out.stdout(text.replace(/\r?\n$/, ''));
}
function rotationEventOf(runtime) {
    return {
        name: 'tool-end',
        hostName: undefined,
        session: undefined,
        cwd: runtime.cwd,
        transcript: undefined,
        title: undefined,
        helper: undefined,
        call: undefined,
        prompt: undefined,
        hostPrompt: false,
        lastReply: undefined,
        stopActive: false,
        start: undefined,
        reason: undefined,
        trigger: undefined,
        model: undefined,
        effort: undefined,
        permission: undefined,
        message: undefined,
        error: undefined,
    };
}
/**
 * Prints a command's output to stdout with the secrets the team's secret guard knows masked, as the secret-redact hook
 * masks a tool's result; a leak files its rotation tasks and names them on stderr. With no known session, as in a
 * person's own terminal, it files none and the line asks for the rotation. With redaction off in the team's
 * config, the output is printed as it is. `guard` is the team's config as loaded before the output was made, so the
 * output cannot turn its own redaction off.
 */
export async function writeRedacted(runtime, guard, output, source) {
    const config = secretGuardOf(guard?.load);
    if (!config.redact) {
        writeOutput(runtime, output);
        return;
    }
    const rules = secretRulesOf(config, runtime.userHome, runtime.platform, secretFilesOf(runtime), secretPatternsOf(guard?.load));
    const redaction = redactorOf(rules).redact(output);
    writeOutput(runtime, typeof redaction.response === 'string' ? redaction.response : output);
    if (redaction.classes.length === 0) {
        return;
    }
    const rotationRuntime = source.session === undefined ? runtime : { ...runtime, env: { ...runtime.env, [ENV.session]: source.session } };
    const rotations = await fileRotations(rotationRuntime, rotationEventOf(rotationRuntime), {
        tool: source.tool,
        kinds: redaction.classes,
        accounts: redaction.accounts,
        // Output a command prints is not a test file's text, so no hit in it is ever taken for a test fixture (T5803 N2).
        fixtures: new Set(),
        fileUnknown: false,
    });
    runtime.out.stderr(redactedLine(redaction, rotationText(rotatorOf(guard?.load), rotations)));
}
