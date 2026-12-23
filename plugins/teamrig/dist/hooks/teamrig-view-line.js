import { parseShell } from "../push-guard/tokenizer.js";
/**
 * Whether a shell line does nothing but run `teamrig view` (T7703, security verdict option C): the one line the
 * install, service-role, host-copies and pass-record guards let name their places, since `view` only reads, only there,
 * and masks secrets in what it prints. Every reading the shell may run must be exactly that one command: parsed whole,
 * nothing left unread, no second command, pipe, background `&`, subshell or substitution, no redirection or stdin, every
 * word known before it runs, and the program the bare word `teamrig`, which the shell finds on its path. A path-named
 * program could be a script the session wrote, and a variable could hold any program, so either reads as any other line.
 */
export function isLoneTeamrigView(call) {
    const readings = call.readings.length === 0 && call.command !== undefined ? [call.command] : call.readings;
    return readings.length > 0 && readings.every((reading) => isViewParse(parseShell(reading, call.dialect)));
}
function isViewParse(parsed) {
    if (!parsed.complete || parsed.skipped || parsed.unreadBodies.length > 0 || parsed.readings !== undefined) {
        return false;
    }
    const [command, ...more] = parsed.commands;
    return command !== undefined && more.length === 0 && isViewCommand(command);
}
function isViewCommand(command) {
    const [program, verb] = command.words;
    return (command.nesting === 0 &&
        command.subshells.length === 0 &&
        command.terminator === '' &&
        command.redirections.length === 0 &&
        command.stdin === undefined &&
        command.words.every((word) => !word.dynamic && word.string === undefined) &&
        program?.text === 'teamrig' &&
        verb?.text === 'view');
}
