import { exitCodeOfEnd } from "../../core/shell-end.js";
import { decodePrompt } from "../../open/prompt.js";
import { commandLine, unrunnableReason } from "../../test-run/shell.js";
import { noPositionals, UsageError } from "../args.js";
import { namedCallerOf, shellWordsOf } from "../inputs.js";
import { writeRedacted } from "../redacted-output.js";
import {} from "../runtime.js";
import { guardLoadOf } from "./hook-guard-load.js";
const SHELL_PROGRAMS = {
    cmd: 'cmd.exe',
    sh: 'sh',
    bash: 'bash',
    powershell: 'powershell.exe',
};
/** The exit code for `end`; an idle end, which a run of redact-exec never has as it sets no idle limit, fails. */
function exitCodeOf(end) {
    return end.kind === 'idle' ? 1 : exitCodeOfEnd(end);
}
function shellFlagOf(args) {
    const value = args.flags.get('shell');
    if (value === undefined) {
        return undefined;
    }
    if (!Object.hasOwn(SHELL_PROGRAMS, value)) {
        throw new UsageError(`--shell must be one of ${Object.keys(SHELL_PROGRAMS).join(', ')}`);
    }
    return SHELL_PROGRAMS[value];
}
function commandOf(args, platform, shell) {
    const encoded = args.flags.get('encoded-command');
    if (encoded === undefined) {
        if (shell !== undefined && args.rest.length > 1) {
            throw new UsageError('pass the command as one quoted word');
        }
        return commandLine(shellWordsOf(args, platform), platform);
    }
    if (args.rest.length > 0 || args.restMarker) {
        throw new UsageError('--encoded-command and -- <command ...> cannot go together');
    }
    const decoded = decodePrompt(encoded);
    if (decoded === undefined) {
        throw new UsageError('--encoded-command is not a valid base64url command');
    }
    const problem = unrunnableReason([decoded], platform);
    if (problem !== undefined) {
        throw new UsageError(problem);
    }
    return decoded;
}
/**
 * `teamrig redact-exec [--session <id|name>] [--shell <cmd|sh|bash|powershell>] (--encoded-command <text> | -- <command ...>)`:
 * loads the team's secret-guard config first, runs the command, redacts secrets from its merged stdout/stderr, files
 * rotation tasks on a leak, and returns the command's own exit code (or `128 + signal`).
 */
export async function redactExec(args, runtime) {
    noPositionals(args);
    const shell = shellFlagOf(args);
    const command = commandOf(args, runtime.platform, shell);
    const session = namedCallerOf(args.flags, runtime.env);
    const guard = await guardLoadOf(runtime.cwd, runtime);
    const result = await runtime.shell.run({ command, cwd: runtime.cwd, env: runtime.env, ...(shell === undefined ? {} : { shell }) });
    await writeRedacted(runtime, guard, result.output, { tool: 'redact-exec', session });
    return exitCodeOf(result.end);
}
