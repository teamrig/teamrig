import { isCiRepeatKind, isLocalWhyReason, kindOfCommand, LOCAL_WHY_MAX_LENGTH, scriptsOfCommand, takesWholeHost } from "./process-request.js";
/** A character that ends a line or steers a terminal: a reason's words are one plain line in a record. */
const NOT_PLAIN = /[\p{Cc}\p{Zl}\p{Zp}]/u;
/** `<reason>: <text>` as `--local-why` takes it, the text trimmed; undefined for another reason, or a text that is empty, too long or no plain line. */
export function parseLocalWhy(given) {
    const colon = given.indexOf(':');
    const reason = given.slice(0, Math.max(colon, 0)).trim();
    const text = given.slice(colon + 1).trim();
    return isLocalWhyReason(reason) && text !== '' && text.length <= LOCAL_WHY_MAX_LENGTH && !NOT_PLAIN.test(text) ? { reason, text } : undefined;
}
/** What ends one command of a shell line, outside quotes: `&&`, `||`, `;`, `|`, `&` and a line's end. */
const COMMAND_ENDS = new Set(['&', '|', ';', '\n', '\r']);
/**
 * A shell line's commands, each as its words, quotes off. A single quote opens a quoted part only at a word's start, as
 * one inside a word is an apostrophe in cmd. It reads a line to recognise a check, never to run it.
 */
function commandsOfLine(line) {
    const commands = [];
    let words = [];
    let word = '';
    let quote;
    const endWord = () => {
        if (word !== '') {
            words.push(word);
            word = '';
        }
    };
    const endCommand = () => {
        endWord();
        if (words.length > 0) {
            commands.push(words);
            words = [];
        }
    };
    for (const char of line) {
        if (quote !== undefined) {
            if (char === quote) {
                quote = undefined;
            }
            else {
                word += char;
            }
        }
        else if (char === '"' || (char === "'" && word === '')) {
            quote = char;
        }
        else if (COMMAND_ENDS.has(char)) {
            endCommand();
        }
        else if (char === ' ' || char === '\t') {
            endWord();
        }
        else {
            word += char;
        }
    }
    endCommand();
    return commands;
}
/** A step's commands: several words are one command, and a single word is a shell line, which may hold more (`cd app && npm test`). */
function commandsOf(words) {
    const [line, ...more] = words;
    return line === undefined || more.length > 0 ? [words] : commandsOfLine(line);
}
/**
 * What of `repeats` a step of `kind` running `words` does again; undefined when CI repeats none of it. A step that
 * pushes, merges, ships or deploys is never a repeat, whatever checks its line runs first: it is the way to CI, or past it.
 * A push is read from the words too, as a given kind may name another.
 */
export function ciRepeatIn(repeats, kind, words) {
    if (takesWholeHost(kind)) {
        return undefined;
    }
    const commands = commandsOf(words);
    const shown = commands.map(kindOfCommand);
    if (shown.includes('push')) {
        return undefined;
    }
    const repeated = [kind, ...shown].find((found) => isCiRepeatKind(found) && repeats.kinds.includes(found));
    if (repeated !== undefined) {
        return { by: 'kind', name: repeated };
    }
    const script = commands.flatMap(scriptsOfCommand).find((name) => repeats.scripts.includes(name));
    return script === undefined ? undefined : { by: 'script', name: script };
}
