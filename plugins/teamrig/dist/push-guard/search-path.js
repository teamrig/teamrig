import { assignmentWord, BASH_SKIPPED } from "./launchers.js";
import { ASSIGNMENT_LIKE, unquotedBindingName } from "./setters.js";
import { DECLARING, KEEPING, programText, setsUnseenValue, watchedVariables } from "./watched-variables.js";
/** The variable a bare `cd` and `~` read. */
export const HOME_FOLDER = watchedVariables('HOME');
/** The variable `cd -` reads. */
export const PREVIOUS_FOLDER = watchedVariables('OLDPWD');
/** A command nothing is known of, so it clears no search path. */
export const UNSURE_RUN = { chained: true, apart: false, opensBody: false };
/** The search path's two names; zsh ties its array to the variable. */
const SEARCH_PATH = watchedVariables('CDPATH', 'cdpath');
/** Keywords whose block's later commands may never run, beside those a program follows (`BASH_SKIPPED`). */
const BLOCK_KEYWORDS = new Set(['for', 'select', 'case', 'function']);
/** Keywords that end a block; a quoted one is a program's name. */
const CLOSING_KEYWORDS = new Set(['}', 'fi', 'done', 'esac']);
/** How the command at `index` of a bash parse runs; see {@link CommandRun}. */
export function commandRun(commands, index) {
    const own = commands[index]?.terminator ?? '';
    const before = commands[index - 1]?.terminator;
    return {
        chained: before !== undefined && (!/[;\n]/.test(before) || /[&|]/.test(before)),
        apart: /(?<![&|])[&|](?![&|])|\|&/.test(own) || /(?<!\|)\|(?!\|)/.test(before ?? ''),
        opensBody: own.startsWith('()') || /^\)\n*$/.test(own),
    };
}
/** `command` past its leading keywords. */
export function unblocked(command) {
    let at = 0;
    for (let word = command[at]; word?.dynamic === false; word = command[at]) {
        if (word.text === 'function') {
            at += 2;
        }
        else if (BASH_SKIPPED.has(word.text) || word.text === 'time' || (word.text === '-p' && command[at - 1]?.text === 'time')) {
            at += 1;
        }
        else {
            break;
        }
    }
    const head = command[at]?.text ?? '';
    const led = command.slice(0, BLOCK_KEYWORDS.has(head) || CLOSING_KEYWORDS.has(head) ? at + 1 : at);
    // The name after `function` is no keyword, whatever it reads like.
    const keywords = led.filter((word, index) => led[index - 1]?.text !== 'function' && !(CLOSING_KEYWORDS.has(word.text) && isQuoted(word)));
    return { words: command.slice(at), inBlock: at > 0 || BLOCK_KEYWORDS.has(command[0]?.text ?? ''), keywords: keywords.map((word) => word.text) };
}
/** Whether any part of a word is quoted or escaped, so bash takes it for no keyword. */
function isQuoted(word) {
    return word.parts?.some((part) => part.quoted) === true;
}
/**
 * What an assignment word does to the search path; undefined when it leaves it as it was. Only a `CDPATH` with
 * nothing but empty and `.` entries clears it: `cdpath=(/srv)` reads as an empty `cdpath=` and a command after it.
 */
function assigned(word) {
    const [, name = '', operator] = ASSIGNMENT_LIKE.exec(word.text) ?? [];
    if (!SEARCH_PATH.names.has(name)) {
        return undefined;
    }
    if (name !== 'CDPATH' || operator === '[' || word.dynamic) {
        return 'set';
    }
    if (searchPathOf(word.text.slice(word.text.indexOf('=') + 1)) === 'set') {
        return 'set';
    }
    return operator === '=' ? 'clear' : undefined;
}
/** The search path a `CDPATH` of this value gives, undefined being none: empty and `.` entries stand for the current folder. */
export function searchPathOf(value) {
    return (value ?? '').split(':').some((entry) => entry !== '' && entry !== '.') ? 'set' : 'clear';
}
/** What `words` do in turn: a setting one wins, as the order they are read in is not worth a looser answer. */
function together(effects) {
    return effects.includes('set') ? 'set' : effects.find((effect) => effect !== undefined);
}
/** What the assignments in front of a command do to the search path of that command alone. */
export function searchPathFor(assignments) {
    return together(assignments.map(assigned));
}
/** The search path a shell started with the variables `env` takes from one that has `search`. */
export function searchPathWith(search, env) {
    return search === 'ignored' ? search : (searchPathFor(env.map(assignmentWord)) ?? search);
}
/**
 * What a bash command does to its shell's search path, given the assignments in front of it and its own words
 * past any keyword, `builtin` or `command`; undefined when it leaves it as it was.
 */
export function searchPathAfter(assignments, words) {
    if (setsUnseenValue(SEARCH_PATH, assignments, words)) {
        return 'set';
    }
    if (words.length === 0) {
        // A quoted `'CDPATH='` is a program's name, which clears nothing.
        return together(assignments.map((word) => (assigned(word) === 'clear' && unquotedBindingName(word) === undefined ? undefined : assigned(word))));
    }
    const name = programText(words);
    const args = words.slice(1);
    if (KEEPING.has(name) && searchPathFor(assignments) === 'set') {
        return 'set';
    }
    if (DECLARING.has(name)) {
        return together(args.map(assigned));
    }
    // `unset -f` removes a function of that name.
    return name === 'unset' && !args.some((word) => word.dynamic || /^-\w*f/.test(word.text)) && args.some((word) => word.text === 'CDPATH') ? 'clear' : undefined;
}
/** Whether bash takes a `cd` target as it is, without the search path: absolute, from home, or from `.` or `..`. */
export function skipsSearchPath(target) {
    return /^(?:\/|[A-Za-z]:[\\/]|~(?:\/|$)|\.{1,2}(?:\/|$))/.test(target);
}
