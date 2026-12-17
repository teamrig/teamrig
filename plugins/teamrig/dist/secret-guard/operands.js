const NO_VALUE = { script: false, values: 0, text: false };
/**
 * Reads GNU style options. Only options known to take a value skip a word: an unknown one is read as a flag, so
 * that its value, not a file, is taken for the script.
 */
function gnuSyntax(options) {
    return {
        isOption: (text) => text.startsWith('-') && text !== '-',
        endsOptions: (text) => text === '--',
        read: (text) => (text.startsWith('--') ? readLong(text, options) : readShort(text, options)),
    };
}
function readLong(text, options) {
    const equals = text.indexOf('=');
    const name = equals < 0 ? text : text.slice(0, equals);
    const abbreviates = (longs) => name.length > 2 && longs.some((long) => long.startsWith(name));
    return { script: abbreviates(options.scriptLong), values: equals < 0 ? (options.long.get(name) ?? 0) : 0, text: abbreviates(options.textLong) };
}
function readShort(text, options) {
    for (let at = 1; at < text.length; at += 1) {
        const letter = text.charAt(at);
        if (options.attached.includes(letter)) {
            return NO_VALUE;
        }
        if (options.valued.includes(letter)) {
            return { script: options.scriptShort.includes(letter), values: at === text.length - 1 ? 1 : 0, text: options.textShort.includes(letter) };
        }
        if (options.scriptShort.includes(letter)) {
            return { script: true, values: 0, text: false };
        }
    }
    return NO_VALUE;
}
/**
 * Reads PowerShell parameters, `-Name value` or `-Name:value`, in any case. Only a valued parameter spelled out in
 * full skips a word, as an abbreviation may name a switch; any abbreviation of the script's parameter gives it, its
 * value being the script's text.
 */
function powerShellSyntax(valued, script) {
    return {
        isOption: (text) => text.startsWith('-') && text !== '-',
        endsOptions: () => false,
        read: (text) => {
            const colon = text.indexOf(':');
            const name = (colon < 0 ? text : text.slice(0, colon)).slice(1).toLowerCase();
            const gives = name !== '' && script.startsWith(name);
            return { script: gives, values: colon < 0 && valued.includes(name) ? 1 : 0, text: gives };
        },
    };
}
/** Reads cmd's `/x` options, whose values follow a colon in the same word; `script` lists those that give it. */
function cmdSyntax(script) {
    return {
        isOption: (text) => text.startsWith('/'),
        endsOptions: () => false,
        read: (text) => {
            const gives = script.some((option) => text.toLowerCase().startsWith(option));
            return { script: gives, values: 0, text: gives };
        },
    };
}
const GREP = gnuSyntax({
    valued: 'ABCDdefm',
    attached: '',
    scriptShort: 'ef',
    textShort: 'e',
    long: new Map(['--regexp', '--file', '--after-context', '--before-context', '--context', '--max-count', '--include', '--exclude', '--exclude-dir', '--label'].map((name) => [name, 1])),
    scriptLong: ['--regexp', '--file'],
    textLong: ['--regexp'],
});
/**
 * `git grep`'s options after the subcommand: its pattern comes first unless `-e` or `-f` gives it, then revisions and
 * paths. `-O` takes its pager in the same word only.
 */
const GIT_GREP = gnuSyntax({
    valued: 'ABCefm',
    attached: 'O',
    scriptShort: 'ef',
    textShort: 'e',
    long: new Map(['--after-context', '--before-context', '--context', '--max-count', '--max-depth', '--threads'].map((name) => [name, 1])),
    scriptLong: [],
    textLong: [],
});
const RIPGREP = gnuSyntax({
    valued: 'ABCEMTefgjmrt',
    attached: '',
    scriptShort: 'ef',
    textShort: 'e',
    long: new Map([
        '--regexp',
        '--file',
        '--after-context',
        '--before-context',
        '--context',
        '--encoding',
        '--max-columns',
        '--type-not',
        '--glob',
        '--iglob',
        '--threads',
        '--max-count',
        '--max-depth',
        '--replace',
        '--type',
    ].map((name) => [name, 1])),
    scriptLong: ['--regexp', '--file'],
    textLong: ['--regexp'],
});
const SED = gnuSyntax({
    valued: 'efl',
    attached: 'i',
    scriptShort: 'ef',
    textShort: 'e',
    long: new Map(['--expression', '--file', '--line-length'].map((name) => [name, 1])),
    scriptLong: ['--expression', '--file'],
    textLong: ['--expression'],
});
const AWK = gnuSyntax({
    valued: 'efvFiElW',
    attached: 'dDLop',
    scriptShort: 'efE',
    textShort: 'e',
    long: new Map(['--source', '--file', '--exec', '--assign', '--field-separator', '--include', '--load'].map((name) => [name, 1])),
    scriptLong: ['--source', '--file', '--exec'],
    textLong: ['--source'],
});
const JQ = gnuSyntax({
    valued: 'L',
    attached: '',
    scriptShort: 'f',
    textShort: '',
    long: new Map([
        ['--arg', 2],
        ['--argjson', 2],
        ['--slurpfile', 2],
        ['--rawfile', 2],
        ['--indent', 1],
    ]),
    scriptLong: ['--from-file'],
    textLong: [],
});
const SELECT_STRING = powerShellSyntax(['pattern', 'path', 'literalpath', 'context', 'encoding', 'include', 'exclude', 'inputobject', 'culture'], 'pattern');
const FINDSTR = cmdSyntax(['/c:', '/g:']);
/** Printers whose first operand is a script or a pattern, not a file, unless an option gives it. */
const SCRIPT_FIRST = new Map([
    ...['grep', 'egrep', 'fgrep', 'zgrep'].map((name) => [name, GREP]),
    ['rg', RIPGREP],
    ...['sed', 'gsed'].map((name) => [name, SED]),
    ...['awk', 'gawk', 'mawk', 'nawk'].map((name) => [name, AWK]),
    ...['jq', 'gojq'].map((name) => [name, JQ]),
    ...['select-string', 'sls'].map((name) => [name, SELECT_STRING]),
    ['findstr', FINDSTR],
]);
/** Printers that read only their stdin: every word is a setting (`tr`'s two sets), never a file. */
const STDIN_ONLY = new Set(['tr']);
/**
 * The words of a printer's call that may name a file it prints: all but the script or pattern it takes, first or
 * as an option's text (`sed 's/x/y/' f`, `grep -n x f`, `grep -e x f`), or none for a program that reads only stdin.
 * When an option gives the script (`grep -e x`, `sed -f s.sed`), every operand may name a file; a script file an
 * option names stays, as `jq --rawfile` prints the file it reads.
 */
export function fileOperands(name, args) {
    if (STDIN_ONLY.has(name)) {
        return [];
    }
    const syntax = SCRIPT_FIRST.get(name);
    return syntax === undefined ? args : operandsOf(args, syntax);
}
/**
 * The words after `git grep` that may name a file it prints: its revisions and paths, never its pattern, whether it
 * comes first or after `-e` (T2175: a search for `process\.env` is not a read of `.env`).
 */
export function gitGrepOperands(args) {
    return operandsOf(args, GIT_GREP);
}
/**
 * The revisions a `git grep` searches: the words before `--` that are neither its pattern, an option, nor a known
 * option's value. An unknown option's value reads as a revision, which git then refuses: the caller's safe side.
 */
export function gitGrepRevisions(args) {
    const script = scriptWords(args, GIT_GREP);
    const revisions = [];
    for (let index = 0; index < args.length; index += 1) {
        const word = args[index];
        if (word === undefined || GIT_GREP.endsOptions(word.text)) {
            break;
        }
        if (GIT_GREP.isOption(word.text)) {
            index += GIT_GREP.read(word.text).values;
        }
        else if (!script.has(index)) {
            revisions.push(word);
        }
    }
    return revisions;
}
function operandsOf(args, syntax) {
    const script = scriptWords(args, syntax);
    return args.filter((_, index) => !script.has(index));
}
/**
 * Where the words that hold the script are: the first operand unless an option gives the script, and the text an
 * option gives it as (the next word, or the option word itself for `--regexp=x`).
 */
function scriptWords(args, syntax) {
    const texts = new Set();
    let first;
    let given = false;
    for (let index = 0; index < args.length; index += 1) {
        const text = args[index]?.text ?? '';
        if (syntax.endsOptions(text)) {
            first ??= index + 1 < args.length ? index + 1 : undefined;
            break;
        }
        if (!syntax.isOption(text)) {
            first ??= index;
            continue;
        }
        const option = syntax.read(text);
        given ||= option.script;
        if (option.text) {
            texts.add(option.values === 0 ? index : index + 1);
        }
        index += option.values;
    }
    if (!given && first !== undefined) {
        texts.add(first);
    }
    return texts;
}
