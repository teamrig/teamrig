import { launch, programName, staticWord } from "../push-guard/launchers.js";
import { lateCommands } from "./late-commands.js";
import { packagedStartOf, startsPerPackage } from "./packaged.js";
import { Location } from "../push-guard/location.js";
import { redirectsInput, stdinUse } from "../push-guard/stdin.js";
import { parseShell } from "../push-guard/tokenizer.js";
import { resolveLiteralVariables } from "../push-guard/variables.js";
/** The outlet of the line's own commands: the screen. */
const SCREEN = { pipe: undefined, substitution: undefined };
/** The scope of the line's own commands: its shell starts them. */
const TOP = { runner: false, runnerArgs: undefined, packageRunner: undefined, late: false, otherConfig: false };
/** Nested scripts deeper than this are not read, as in the push guard. */
const MAX_SCRIPT_DEPTH = 8;
/** A separator that pipes a command's output into the next one: `|`, `|&`, `)|` after a group, or `|(` before a subshell, not `||`. */
const PIPE_END = /(?:^|[^|])\|&?[\n(]*$/;
/** The end of a separator that opens a subshell or a group for the next command. */
const OPENS_BRACKET = /\(\n*$/;
/** The words before a command that open a block of more commands than that one; a loop's body counts as late. */
const BLOCK_WORDS = new Set(['{', 'if']);
/** What `command` runs, each in the order it runs. */
export function runsOf(command, context) {
    const runs = noRuns();
    walkLine(command, context, runs);
    return runs;
}
/**
 * What `command` runs, cut before each program `picks` names: the first part is all that comes before the first pick,
 * each next one a pick with what follows it up to the next. What a command sets for the program it starts
 * (`NAME=v cmd`) stands in the part before that program. Each run is in one part, so reading them all costs one walk.
 */
export function runsCutBefore(command, context, picks) {
    const parts = [];
    const walk = {
        ...noRuns(),
        starting: (run) => {
            if (picks(run)) {
                parts.push(takenRuns(walk));
            }
        },
    };
    walkLine(command, context, walk);
    return [...parts, takenRuns(walk)];
}
/** What a line that runs nothing runs. */
export function noRuns() {
    return { programs: [], bare: [], opaque: [], fedShells: [], foreignShells: [], envEdits: [], files: [], moves: [], unreadEvals: [], shellScripts: [], loneRedirections: [] };
}
/** Takes what `runs` holds, leaving it empty. */
function takenRuns(runs) {
    const { programs, bare, opaque, fedShells, foreignShells, envEdits, files, moves, unreadEvals, shellScripts, loneRedirections } = runs;
    const shells = { fedShells: fedShells.splice(0), foreignShells: foreignShells.splice(0), unreadEvals: unreadEvals.splice(0), shellScripts: shellScripts.splice(0), loneRedirections: loneRedirections.splice(0) };
    return { programs: programs.splice(0), bare: bare.splice(0), opaque: opaque.splice(0), ...shells, envEdits: envEdits.splice(0), files: files.splice(0), moves: moves.splice(0) };
}
function walkLine(command, context, runs) {
    visitScript(staticWord(command), context.dialect, new Location(context.cwd, context.home), 0, TOP, runs, SCREEN, false);
}
/** The programs `command` starts, in the order it starts them. */
export function programsOf(command, context) {
    return runsOf(command, context).programs;
}
/**
 * Visits each command of a script; a plain `cat` hands its stdin down a pipe, so `cat <<EOF | bash` runs the body.
 * `scope` says who started the script; `outlet` takes the output of its commands that send it nowhere else;
 * `fed` is true when the command that started it has a fed stdin, which its own commands inherit.
 */
function visitScript(script, dialect, location, depth, scope, runs, outlet, fed) {
    if (depth > MAX_SCRIPT_DEPTH) {
        return;
    }
    const parsed = parseShell(script.text, dialect);
    // The line's own shell has the user's HOME; a script it starts may be handed another (`HOME=x bash -c`).
    const commands = dialect === 'bash' ? resolveLiteralVariables(parsed, depth === 0 ? location.home : undefined) : parsed.commands;
    let piped;
    /** Per nesting depth: the pipe the last command read at that depth sends its output into, if it pipes. */
    const pipes = new Map();
    /** Commands inside a substitution still waiting for the command after them that holds it, deepest last. */
    const unheld = [];
    /** PowerShell: the groups the reader is inside, innermost last. */
    const groups = [];
    const late = lateCommands(commands, dialect);
    for (const [index, command] of commands.entries()) {
        const pipeIn = pipes.get(command.nesting);
        const ownPipe = PIPE_END.test(command.terminator) ? { into: undefined, more: OPENS_BRACKET.test(command.terminator) } : undefined;
        if (ownPipe === undefined) {
            pipes.delete(command.nesting);
        }
        else {
            pipes.set(command.nesting, ownPipe);
        }
        const ownSubstitution = command.nesting > 0 ? { holder: undefined } : undefined;
        const grouped = dialect === 'powershell' && groups.length > 0;
        const outermost = command.nesting === 0 && !grouped;
        /** In `X (a) | y`, the pipe after the `)` takes the output of X, not of a. */
        const closed = dialect === 'powershell' && ownPipe !== undefined ? closedBeforePipe(command.terminator, groups) : undefined;
        const pipe = closed?.held === true ? undefined : (ownPipe ?? (outermost ? outlet.pipe : undefined));
        if (closed?.held === true && closed.holder !== undefined) {
            closed.holder.pipe = ownPipe;
        }
        const substitution = ownSubstitution ?? (grouped ? { holder: groups.at(-1)?.holder } : outlet.substitution);
        let stdin = command.stdin;
        if (piped !== undefined && command.nesting <= piped.nesting) {
            stdin ??= command.nesting === piped.nesting && !redirectsInput(command) ? piped.body : undefined;
            piped = undefined;
        }
        location.enter(command.subshells);
        const inlet = { fromPipe: pipeIn !== undefined, text: stdin, fed: pipeIn !== undefined || stdin !== undefined || (fed && command.nesting === 0) };
        const visited = visitCommand(command, inlet, { pipe, substitution }, dialect, location, depth, { ...scope, late: scope.late || late[index] === true }, runs);
        if (pipeIn !== undefined) {
            pipeIn.into = visited?.run;
            // The commands of a substitution stand before the command holding it.
            pipeIn.more ||= BLOCK_WORDS.has(command.words[0]?.text.toLowerCase() ?? '') || (commands[index - 1]?.nesting ?? 0) > command.nesting;
        }
        const holder = visited?.run ?? visited?.bare;
        for (let waiting = unheld.at(-1); waiting !== undefined && waiting.nesting > command.nesting; waiting = unheld.at(-1)) {
            waiting.slot.holder = holder;
            unheld.pop();
        }
        if (ownSubstitution !== undefined) {
            unheld.push({ nesting: command.nesting, slot: ownSubstitution });
        }
        if (dialect === 'powershell') {
            trackGroups(command.terminator, { holder, held: command.words.length > 0 }, groups);
        }
        if (stdin !== undefined) {
            piped = visited !== undefined && stdinUse(command, visited.launched) === 'passed' ? { body: stdin, nesting: command.nesting } : undefined;
        }
    }
}
/** Visits one simple command; returns what it starts, or undefined for a `cd`. */
function visitCommand(command, inlet, outlet, dialect, location, depth, scope, runs) {
    if (location.apply(command.words, dialect)) {
        runs.moves.push(command.words);
        return undefined;
    }
    if (command.words.length === 0) {
        runs.loneRedirections.push(...command.redirections);
    }
    const launched = launch(command.words, dialect, inlet.text);
    runs.shellScripts.push(...launched.shellScripts);
    if (launched.edits.set.length > 0 || launched.edits.unset.length > 0 || launched.edits.emptied) {
        runs.envEdits.push(launched.edits);
    }
    const script = launched.kind === 'opaque' ? launched.template : launched.kind === 'script' ? launched : undefined;
    if (script !== undefined) {
        const inner = location.child();
        script.chdirs.forEach((chdir) => inner.moveTo(chdir, dialect));
        if (script.sameShell && script.script.dynamic && script.late !== true) {
            runs.unreadEvals.push(script.script);
        }
        const started = {
            ...scope,
            runner: scope.runner || script.runner,
            runnerArgs: script.runnerArgs ?? scope.runnerArgs,
            late: scope.late || script.late === true || script.loose === true,
            otherConfig: scope.otherConfig || script.otherConfig,
        };
        visitScript(script.script, script.dialect, inner, depth + 1, started, runs, outlet, inlet.fed);
        if (script.sameShell) {
            location.adopt(inner);
        }
    }
    if (launched.kind === 'program' && !launched.program.dynamic) {
        const inner = location.child();
        launched.chdirs.forEach((chdir) => inner.moveTo(chdir, dialect));
        const run = {
            name: programName(launched.program.text),
            program: launched.program,
            args: launched.args,
            dialect,
            dir: inner.dir,
            redirections: command.redirections,
            stdin: inlet.text,
            piped: inlet.fromPipe,
            stdinArgs: launched.stdinArgs,
            runner: scope.runner || launched.runner,
            runnerArgs: launched.runnerArgs ?? scope.runnerArgs,
            packageRunner: scope.packageRunner,
            pipe: outlet.pipe,
            captured: launched.captured,
            substitution: outlet.substitution,
            late: scope.late || launched.loose === true,
            otherConfig: scope.otherConfig || launched.otherConfig,
        };
        runs.starting?.(run);
        runs.programs.push(run);
        visitPackaged(run, launched.env, command, inlet, outlet, inner, depth, runs);
        return { launched, run, bare: undefined };
    }
    else if (launched.kind === 'opaque' && launched.command !== undefined) {
        runs.opaque.push({ ...launched.command, dialect });
    }
    else if (launched.kind === 'opaque' && launched.stdinScript === true && inlet.fed) {
        runs.fedShells.push(dialect);
    }
    else if ((launched.kind === 'nothing' || launched.kind === 'file') && command.words.length > 0) {
        if (launched.kind === 'file') {
            const inner = location.child();
            launched.chdirs.forEach((chdir) => inner.moveTo(chdir, dialect));
            runs.files.push({ file: launched.file, dialect, dir: inner.dir });
        }
        // A shell handed a script file starts at the shell, past any wrapper before it (T1302).
        const words = launched.kind === 'file' ? launched.command : command.words;
        const bare = { words, dialect, redirections: command.redirections, pipe: outlet.pipe, substitution: outlet.substitution };
        runs.bare.push(bare);
        return { launched, run: undefined, bare };
    }
    return { launched, run: undefined, bare: undefined };
}
/**
 * Visits what a package runner or a version manager starts besides itself (T3069), one script level deeper, in the
 * folder, stdin and outlet of the run that starts it: the words as a command of their own, a shell mode's line as a
 * script, in every dialect it may run in. Each run it finds names the outermost runner in `packageRunner`; a shell
 * the line names that the walker cannot read is kept in `foreignShells`.
 */
function visitPackaged(run, env, command, inlet, outlet, location, depth, runs) {
    const starts = depth < MAX_SCRIPT_DEPTH ? packagedStartOf(run.name, run.args, env) : [];
    const scope = { runner: run.runner, runnerArgs: run.runnerArgs, packageRunner: run.packageRunner ?? run.program, late: run.late || startsPerPackage(run.name, run.args), otherConfig: run.otherConfig };
    for (const start of starts) {
        switch (start.kind) {
            case 'words':
                visitCommand({ ...command, words: start.words }, inlet, outlet, run.dialect, location.child(), depth + 1, scope, runs);
                break;
            case 'script':
                visitScript(start.script, start.dialect, location.child(), depth + 1, scope, runs, outlet, inlet.fed);
                break;
            case 'foreign-shell':
                runs.foreignShells.push(start.shell);
        }
    }
}
/** PowerShell: opens `group` at each `(` of the terminator, and closes one at each `)`. */
function trackGroups(terminator, group, groups) {
    for (const char of terminator) {
        if (char === '(') {
            groups.push(group);
        }
        else if (char === ')') {
            groups.pop();
        }
    }
}
/** PowerShell: the last group a terminator ending in a pipe closes before it, whose holder's output the pipe takes. */
function closedBeforePipe(terminator, groups) {
    const open = [...groups];
    let closed;
    for (const char of terminator) {
        if (char === '(') {
            open.push({ holder: undefined, held: false });
        }
        else if (char === ')') {
            closed = open.pop();
        }
    }
    return closed;
}
