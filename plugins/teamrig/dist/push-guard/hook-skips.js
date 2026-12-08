import { configWrite, HOOKS_PATH_KEY } from "./invocations.js";
import { globs } from "./tokenizer.js";
function spec(shortSkips, valuedShorts, attachedShorts, valuedLongs) {
    return { shortSkips, valuedShorts, attachedShorts, valuedLongs: new Set(valuedLongs.map((name) => `--${name}`)) };
}
/** The git commands that run hooks and take `--no-verify`, with how each reads its options. */
const HOOKED = new Map([
    [
        'commit',
        spec(true, 'mFCct', 'uS', [
            'message',
            'file',
            'reuse-message',
            'reedit-message',
            'fixup',
            'squash',
            'author',
            'date',
            'template',
            'cleanup',
            'trailer',
            'pathspec-from-file',
        ]),
    ],
    ['push', spec(false, 'o', '', ['repo', 'receive-pack', 'exec', 'push-option'])],
    ['merge', spec(false, 'mFsX', 'S', ['message', 'file', 'strategy', 'strategy-option', 'into-name', 'cleanup'])],
    [
        'pull',
        spec(false, 'sXj', '', ['strategy', 'strategy-option', 'depth', 'deepen', 'shallow-since', 'shallow-exclude', 'upload-pack', 'jobs', 'negotiation-tip', 'server-option']),
    ],
    ['rebase', spec(false, 'sXxC', 'S', ['onto', 'strategy', 'strategy-option', 'exec', 'whitespace'])],
    ['am', spec(true, 'Cp', 'S', ['whitespace', 'directory', 'exclude', 'include', 'patch-format', 'resolvemsg', 'empty'])],
    ['send-email', spec(false, '', '', [])],
]);
const NO_VERIFY = '--no-verify';
/** The shortest `--no-verify` git takes: `--no-` alone names no option. */
const MIN_NO_VERIFY = '--no-v'.length;
/** True for `--no-verify` or an abbreviation git expands to it. */
function isNoVerify(name) {
    return name.length >= MIN_NO_VERIFY && NO_VERIFY.startsWith(name);
}
/**
 * What in `args` turns the hooks off, read as `options` says: the last of `--no-verify` (or `-n`) and `--verify`
 * wins, a value is never an option, and `--` or `--end-of-options` ends the options. A word only known when it runs
 * is not read as an option.
 *
 * A `--verify` cancels a skip only when every option word, values included, is written out: the shell drops an empty
 * value and splits an unquoted one (5.1 also splits one holding a double quote), and puts the file names a glob matches
 * in its place, so a word only known when it runs, or a glob (`-?` may be `-m`), may change which word git reads as an
 * option. With such a word among them, the last skip written counts.
 */
function skipOption(args, options) {
    let skip;
    let written;
    let doubtful = false;
    /** Takes the word after `index` as a value, noting whether it is only known when it runs. */
    const valueAfter = (index) => {
        const value = args[index + 1];
        doubtful ||= value !== undefined && (value.dynamic || globs(value));
        return index + 1;
    };
    for (let index = 0; index < args.length; index += 1) {
        const word = args[index];
        if (word === undefined || word.text === '--' || word.text === '--end-of-options') {
            break;
        }
        const { text } = word;
        doubtful ||= word.dynamic || globs(word);
        if (word.dynamic || !text.startsWith('-') || text === '-') {
            continue;
        }
        if (text.startsWith('--')) {
            const equals = text.indexOf('=');
            const name = equals === -1 ? text : text.slice(0, equals);
            if (isNoVerify(name)) {
                skip = text;
                written = text;
            }
            else if (name === '--verify') {
                skip = undefined;
            }
            else if (equals === -1 && options.valuedLongs.has(name)) {
                index = valueAfter(index);
            }
            continue;
        }
        for (let at = 1; at < text.length; at += 1) {
            const short = text.charAt(at);
            if (short === 'n' && options.shortSkips) {
                skip = '-n';
                written = '-n';
            }
            else if (options.valuedShorts.includes(short)) {
                index = at === text.length - 1 ? valueAfter(index) : index;
                break;
            }
            else if (options.attachedShorts.includes(short)) {
                break;
            }
        }
    }
    return doubtful ? written : skip;
}
/** What a `git config` invocation does to `core.hooksPath`, as written; undefined when it leaves the key alone. */
function hooksPathWrite(invocation) {
    const write = configWrite(invocation.args);
    if (write === undefined || write.key.dynamic || write.key.text.toLowerCase() !== HOOKS_PATH_KEY) {
        return undefined;
    }
    return write.kind === 'set' ? `git config ${write.key.text} ${write.value.text}` : `git config --unset ${write.key.text}`;
}
/** What turns one invocation's hooks off: an option, an override it inherits, or a `git config` of the hooks folder. */
function skipOf(invocation) {
    if (invocation.subcommand === 'config') {
        return hooksPathWrite(invocation);
    }
    const options = HOOKED.get(invocation.subcommand);
    if (options === undefined) {
        return undefined;
    }
    return skipOption(invocation.args, options) ?? invocation.hooksOverride;
}
/**
 * The git commands among `invocations` that run without the repository's hooks: a hooked command (commit, push,
 * merge, pull, rebase, am, send-email) given `--no-verify` (`-n` for commit and am) or run under a hooks override
 * (see `GitInvocation.hooksOverride`), and a `git config` that sets or unsets `core.hooksPath`, which moves every
 * later command off the hooks.
 */
export function hookSkips(invocations) {
    return invocations.flatMap((invocation) => {
        const by = skipOf(invocation);
        return by === undefined ? [] : [{ dir: invocation.dir, subcommand: invocation.subcommand, by }];
    });
}
