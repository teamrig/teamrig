import * as nodePath from 'node:path';
import { KIT_NAME } from "../core/home.js";
import { bashDrivePath, resolveDir } from "../push-guard/folder-paths.js";
import { isStaticWord, parseShell } from "../push-guard/tokenizer.js";
import { rerunOf } from "./rerun-forms.js";
/** A leading `NAME=value` word, which sets a variable for the command instead of naming its program. */
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
/** Whether the guard looks at this event: the switch is on and it is a bash call about to run. */
export function guardsCdCompound(enabled, event) {
    const { call } = event;
    return enabled && event.name === 'tool-start' && call?.kind === 'shell' && call.dialect === 'bash';
}
function rerunCompound(command, place) {
    const rerun = rerunOf('bash', command);
    if (rerun?.folder === undefined) {
        return undefined;
    }
    return rerun.programs.includes('git') || leaves(rerun.folder, place) ? { form: rerun.form, cd: `cd ${rerun.folder}` } : undefined;
}
/**
 * The rerun form of a Bash `command` whose leading `cd D &&` Claude Code asks about: git runs after the move, or D lies
 * outside `place.cwd`. Undefined for any other line, and for one with no rerun form.
 */
export function cdCompoundForm(command, place) {
    return rerunCompound(command, place)?.form;
}
/**
 * What the guard holds against a Bash `command` Claude Code asks about: its rerun form when {@link cdCompoundForm}
 * gives one, else `drop-cd` for a line of two or more commands with a `cd` after which git runs or that may leave
 * `place.cwd`, naming the first such `cd`. Undefined for any other line: no `cd`, a `cd` alone, or one that stays in
 * the folder and runs no git.
 */
export function cdCompoundOf(command, place) {
    const rerun = rerunCompound(command, place);
    if (rerun !== undefined) {
        return { kind: 'rerun', ...rerun };
    }
    const commands = parseShell(command, 'bash').commands;
    const first = commands.findIndex(isCd);
    const cd = commands[first];
    if (cd === undefined || commands.length < 2) {
        return undefined;
    }
    const after = commands.slice(first);
    const found = after.some((each) => programOf(each) === 'git') ? cd : cdMovingOut(after, place);
    return found === undefined ? undefined : { kind: 'drop-cd', cd: found.words.map((word) => word.text).join(' ') };
}
/** What the guard holds against the line of a hook event's shell call, as {@link cdCompoundOf} gives it. */
export function cdCompoundOfEvent(event, place) {
    const { call } = event;
    return call?.kind !== 'shell' || call.command === undefined ? undefined : cdCompoundOf(call.command, place);
}
/**
 * Why the line is refused: the rerun form to run instead, or the `cd` found and the ways to run the line with no `cd`.
 * The found `cd` comes early, as a triage preview cuts a long reason too.
 */
export function cdCompoundReason(compound) {
    const found = compound.kind === 'drop-cd' ? ` (here \`${compound.cd}\`)` : '';
    const why = `${KIT_NAME} picker guard: Claude Code asks a person before a \`cd\` compound${found} that runs git or leaves the session's` +
        ' folder, and that prompt holds this session until someone answers. Do not retry this line;';
    if (compound.kind === 'rerun') {
        return `${why} rerun it as: ${compound.form}`;
    }
    return (`${why} a folder only known when it runs counts as leaving. Drop the \`cd\`: run git as \`git -C <dir> ...\`,` +
        ' anything else as `env -C <dir> <command>`, or name files by absolute path.');
}
/** A command that runs `cd`. */
function isCd(command) {
    return programOf(command) === 'cd';
}
/** The program a command runs, past its leading `NAME=value` words; undefined for one that is only those. */
function programOf(command) {
    return command.words.find((word) => !ASSIGNMENT.test(word.text))?.text;
}
/**
 * The first `cd` of `commands` that may move outside the session's folder: its folder is only known when it runs (a
 * variable, `~`, `-`, an option, none at all), or it resolves outside from where the cds before it left the line. A
 * `cd` inside a subshell moves no command after it, so the walk goes on from where the line was. Undefined when none does.
 */
function cdMovingOut(commands, place) {
    const cwd = sessionFolder(place);
    let at = cwd;
    for (const command of commands.filter(isCd)) {
        const folder = cdFolder(command);
        const target = folder === undefined ? undefined : resolveFrom(at, folder, place);
        if (outside(cwd, target, place)) {
            return command;
        }
        if (command.subshells.length === 0) {
            at = target;
        }
    }
    return undefined;
}
/** The folder a `cd` names when its one word is static text, not an option or `-`; else undefined. */
function cdFolder(command) {
    const [, folder, ...more] = command.words;
    return folder !== undefined && more.length === 0 && isStaticWord(folder) && !folder.text.startsWith('-') ? folder.text : undefined;
}
/** True when `folder`, resolved from the session's folder, is not that folder or one inside it. */
function leaves(folder, place) {
    const cwd = sessionFolder(place);
    return outside(cwd, resolveFrom(cwd, folder, place), place);
}
/** The session's folder, resolved, with a Git Bash drive path read as its drive. */
function sessionFolder(place) {
    return resolveFrom(undefined, place.cwd, place);
}
/** Where `folder` leads from `from`, a Git Bash drive path read as its drive. */
function resolveFrom(from, folder, place) {
    return resolveDir(from, bashDrivePath(folder, place.home), place.home, place.host ?? nodePath);
}
/** True when `target` is not `cwd` or a folder inside it, or either is unknown. */
function outside(cwd, target, place) {
    if (cwd === undefined || target === undefined) {
        return true;
    }
    const rules = [cwd, target].some((path) => /^[A-Za-z]:/.test(path)) ? nodePath.win32 : (place.host ?? nodePath);
    const relative = rules.relative(cwd, target);
    return relative === '..' || relative.startsWith(`..${rules.sep}`) || rules.isAbsolute(relative);
}
