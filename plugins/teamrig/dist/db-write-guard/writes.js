import { NODE_CODE, NODE_NO_SCRIPT, NODE_VALUED } from "../core/node-options.js";
import { programsOf } from "../package-guard/programs.js";
import { resolveDir } from "../push-guard/folder-paths.js";
import { programName } from "../push-guard/launchers.js";
import { remoteLineOf, skipOptions } from "../secret-guard/remote.js";
import { clientWritesIn, documentShellWritesIn, isKeyValueWrite, keyValueCommandWritesIn, luaWritesIn, sqlWritesIn } from "./verbs.js";
/** One write as a phrase: "psql runs DROP", "node scripts/backfill.ts runs with --apply". */
export function describeDbWrite(write) {
    const what = write.entrypoint ? `runs with ${write.writes.join(', ')}` : `runs ${write.writes.join(', ')}`;
    return `${write.program} ${what}${write.elsewhere ? ' in a container or on a remote host' : ''}`;
}
/** What a line sets to change how psql reads its SQL: a character set, or a start file that may set one. */
const PSQL_SETTING = /client_?encoding|psqlrc/i;
/**
 * The SQL clients the guard knows whatever the team sets. A store named by its product (a document shell, a
 * key-value client) is the team's to add in `dbWriteGuard.programs`, read before these.
 */
const BUILT_IN_PROGRAMS = [
    { name: 'psql', reads: 'sql-command', sql: 'psql' },
    { name: 'mysql', reads: 'sql-execute', sql: 'mysql' },
    { name: 'mariadb', reads: 'sql-execute', sql: 'mysql' },
    { name: 'sqlite3', reads: 'sql-database-file', sql: 'sqlite' },
];
const NODE_RUNTIMES = new Set(['node', 'tsx', 'ts-node']);
const ECHOES = new Set(['echo', 'printf', 'write-output', 'write']);
const FILE_PRINTERS = new Set(['cat', 'type', 'get-content', 'gc']);
/** A file name's extension: a document shell runs a word ending in one as a script (`fix.js`), when it is no option or address. */
const FILE_EXTENSION = /\.[A-Za-z0-9]+$/;
/** Options of a key-value command-line client that take the next word as their value: its host, port, auth, TLS files. */
const KEY_VALUE_CLI_VALUED = new Set([
    '-h', '-p', '-s', '-a', '-u', '-n', '-r', '-i', '-d', '-D', '-t', '--user', '--pass', '--askpass', '--cacert',
    '--cacertdir', '--cert', '--key', '--sni', '--tls-ciphers', '--tls-ciphersuites', '--pattern', '--count',
    '--quoted-pattern', '--memkeys-samples', '--rdb', '--functions-rdb', '--replica', '--pipe-timeout', '--cluster',
]);
/** sqlite3 options that take the next word as their value. */
const SQLITE_VALUED = new Set([
    '-cmd', '-init', '-separator', '-newline', '-nullvalue', '-vfs', '-mmap', '-maxsize', '-lookaside', '-pagecache',
    '-heap', '-escape',
]);
/**
 * The writes a command line makes to a database by hand: SQL a client runs, the code a team's database program
 * runs, and Node code that writes through a client the team names and the code loads, here or in a container or on
 * a remote host. Code is read from the line, from the files it names and from what it pipes or redirects in; a file
 * the guard cannot read, and code only known when the line runs, raise no doubt.
 */
export async function dbWritesOf(command, context) {
    return writesOfLine(command, context, { readText: (path) => readLocal(context.files, path), elsewhere: false, inherited: { texts: [], exact: true }, wholeSql: false });
}
/**
 * How much of a file a line names is read for its writes. A script or a SQL file is far smaller, while a dump fed to
 * a client (`psql app < dump.sql`) can be gigabytes, which the hook would hold in memory past its timeout. A write
 * further into a file is missed.
 */
const READ_LIMIT_BYTES = 1024 * 1024;
/** Two leading separators: a network share (`\\host\share`) or a Windows device path, which opening reaches before the human answers. */
const NETWORK_PATH = /^[\\/]{2}/;
/**
 * The first MiB of a file the host holds; undefined for a path on a network share, for no regular file (a pipe, a
 * device, a folder) and for a file it cannot read, which raises no doubt.
 */
async function readLocal(files, path) {
    if (NETWORK_PATH.test(path)) {
        return undefined;
    }
    try {
        return await files.readHead(path, READ_LIMIT_BYTES);
    }
    catch {
        return undefined;
    }
}
async function writesOfLine(command, context, scan) {
    const runs = programsOf(command, context);
    const read = {
        ...scan,
        // A line of more than one command may read part of what it is handed before a client reads the rest.
        inherited: { ...scan.inherited, exact: scan.inherited.texts.length === 0 || (scan.inherited.exact && !/[;&|\n`(){}]/.test(command)) },
        wholeSql: scan.wholeSql || PSQL_SETTING.test(command),
    };
    const line = { command, runs, redirectsGroup: feedsGroup(command) };
    const found = [];
    for (const run of runs) {
        found.push(...(await writesOfRun(run, line, context, read)));
    }
    return found;
}
/** True when a `<` follows a `)` on one line: it may feed a whole group, whose last command then reads what the others left. */
function feedsGroup(command) {
    return command.replaceAll('\\\n', ' ').split('\n').some((line) => {
        const close = line.indexOf(')');
        return close !== -1 && line.includes('<', close);
    });
}
/** A step that changes no file, up to the command after it: a folder, a variable or a shell option set. */
const QUIET_STEP = /^\s*(?:#[^\n]*\n|(?:cd|export|set)\b(?:[^;&|<>`(){}\n])*(?:&&|;|\n))/;
const QUIET_PROGRAMS = new Set(['cd', 'export', 'set']);
/** What may run a command of the line again, or run one before the command that holds it. */
const REPEATS = /\b(?:for|foreach|while|until|select)\b|[`]|[$<>]\(/;
/** True when nothing else on the line runs before `run`, so a file it reads holds what the guard reads of it now. */
function filesSettled(run, { command, runs }) {
    if (REPEATS.test(command) || runs.slice(0, runs.indexOf(run)).some((other) => !QUIET_PROGRAMS.has(other.name))) {
        return false;
    }
    let rest = command;
    for (let step = QUIET_STEP.exec(rest); step !== null; step = QUIET_STEP.exec(rest)) {
        rest = rest.slice(step[0].length);
    }
    // The line's first command: a program only known when it runs shows in no run.
    const first = /^\s*(?:[A-Za-z_]\w*=\S*\s+)*([^;&|<>`(){}\n]*)/.exec(rest)?.[1] ?? '';
    const words = first.split(/\s+/);
    const at = words.findIndex((word) => word === run.program.text || word.endsWith(`/${run.program.text}`));
    return at !== -1 && !words.slice(0, at).some((word) => word.includes('$'));
}
async function writesOfRun(run, line, context, scan) {
    const own = await inputOf(run, line.runs, (dir, path) => readAt(dir, path, context.home, scan.readText));
    const settled = filesSettled(run, line);
    const ownExact = own.length === 0 ||
        (own.length === 1 &&
            // What a pipe hands on may be all a group or a loop writes out, of which the line's runs show the last command alone.
            !run.piped &&
            !run.stdinArgs &&
            !line.redirectsGroup &&
            (run.stdin === undefined ? settled : !run.stdin.dynamic) &&
            // One shell takes the last of two, another hands the program both.
            run.redirections.filter((redirection) => /^0?</.test(redirection.operator)).length <= 1);
    const input = own.length > 0 || run.piped ? { texts: own, exact: ownExact } : scan.inherited;
    const remote = remoteLineOf(run);
    if (remote !== undefined) {
        // The remote side's files are not the host's, and its folder is unknown.
        const elsewhere = { readText: async () => undefined, elsewhere: true, inherited: input, wholeSql: scan.wholeSql };
        return writesOfLine(remote.line, { ...context, cwd: undefined, dialect: remote.dialect }, elsewhere);
    }
    const call = { name: run.name, args: run.args };
    const read = (path) => readAt(run.dir, path, context.home, scan.readText);
    const write = (program, writes, entrypoint = false) => writes.length === 0 ? [] : [{ program, writes, entrypoint, elsewhere: scan.elsewhere }];
    const reading = readingOf(call.name, context.rules.programs);
    if (reading !== undefined) {
        return write(call.name, unique(await programWrites(reading, call.args, { ...input, exact: input.exact && !scan.wholeSql }, read, settled)));
    }
    if (NODE_RUNTIMES.has(call.name)) {
        return nodeWrites(call, input.texts, read, context.rules, write);
    }
    return [];
}
/**
 * How a program takes its code: the team's own entry first, so a team can read a built-in name its own way. A shape
 * says how the words carry SQL, not how the server lexes it (DuckDB takes a database file, then PostgreSQL-like SQL),
 * so the SQL of a team's program skips no comment.
 */
function readingOf(name, programs) {
    const own = programs.find((program) => programName(program.name) === name);
    if (own !== undefined) {
        return { shape: own.reads, sql: 'unknown' };
    }
    const builtIn = BUILT_IN_PROGRAMS.find((program) => programName(program.name) === name);
    return builtIn === undefined ? undefined : { shape: builtIn.reads, sql: builtIn.sql };
}
/** The writes a database program makes, read from its words, the files they name and its input, by its shape. */
async function programWrites({ shape, sql: client }, args, input, read, settled) {
    const texts = args.map((arg) => arg.text);
    const sqlWrites = async (onLine, paths = []) => {
        const files = await readAll(paths, read);
        const sql = [...onLine, ...files, ...input.texts];
        // What one text sets holds for the next, so one the guard cannot see, whose quotes may stay open, makes them all
        // match whole: a word only known when the line runs, a file it cannot read or the line may change first, input
        // the line does not show.
        const seen = input.exact && files.length === paths.length && (settled || paths.length === 0) && !args.some((arg) => arg.dynamic && onLine.some((text) => arg.text.endsWith(text)));
        return sqlWritesIn(sql, seen && !readsItsOwnWay(client, texts, onLine, sql) ? client : 'unknown');
    };
    switch (shape) {
        case 'document-shell': {
            const files = [...optionValues(texts, ['-f', '--file']), ...texts.filter(isScriptWord)];
            const code = [...optionValues(texts, ['--eval']), ...(await readAll(files, read)), ...input.texts];
            return code.flatMap(documentShellWritesIn);
        }
        case 'key-value-cli':
            return keyValueWrites(texts, input.texts, read);
        case 'sql-command':
            return sqlWrites(optionValues(texts, ['-c', '--command']), optionValues(texts, ['-f', '--file']));
        case 'sql-execute':
            return sqlWrites(optionValues(texts, ['-e', '--execute']));
        case 'sql-database-file': {
            const database = skipOptions(texts, 0, SQLITE_VALUED);
            return sqlWrites([...texts.slice(database + 1), ...optionValues(texts, ['-cmd'])]);
        }
    }
}
/**
 * A mysql word that echoes each statement (`-v`, also in a bundle, `--verbose`), ends statements its own way
 * (`--delimiter`), or sets or loads settings its strings are read by (`--default-character-set`, `--defaults-file`,
 * `--init-command`), each in any short form it takes; a match elsewhere only reads the run more strictly.
 */
const MYSQL_OWN_READING = /^(?:-[A-Za-z]*v|--(?:loose[-_])?(?:v|de|init))/;
/**
 * True when a client's words make it echo the SQL it reads, comments too, to what may run them, or read it by a rule
 * of its own: `sql` is all it reads, `onLine` what its words carry.
 */
function readsItsOwnWay(client, texts, onLine, sql) {
    switch (client) {
        case 'psql':
            // A -c value that starts with a backslash is one command to its end, line breaks and all.
            return psqlEchoes(texts, sql) || onLine.some((text) => text.startsWith('\\'));
        case 'mysql':
            // It joins the values of several -e options into one text.
            return onLine.length > 1 || texts.some((text) => MYSQL_OWN_READING.test(text));
        case 'sqlite':
            // An -init file is not read here.
            return texts.some((text) => /^--?(?:echo|init)$/.test(text));
        case 'unknown':
            return true;
    }
}
/** psql's short options that take a value: the rest of their word, or the next word, is that value. */
const PSQL_VALUED = 'cdfFhLopPRTUv';
/** psql's long options that echo its input to its output, each also taken by any prefix past `--echo-`. */
const PSQL_ECHO_OPTIONS = ['echo-all', 'echo-queries', 'echo-errors'];
/**
 * True when a psql run echoes the SQL it reads, comments included, to its output or a log file: `-a`, `-e`, `-b` or
 * `-L`, alone or in a bundle (`-Xa`), their long names, or the ECHO variable set by `-v`, `--set`, `--variable` or
 * `\set` in the SQL.
 */
function psqlEchoes(texts, sql) {
    // `-vECHO=all`, `-v ECHO=all`, `--set=ECHO=all`; a match elsewhere only reads the run more strictly.
    if (texts.some((text) => /(?:^|[v=])ECHO=/.test(text)) || sql.some((text) => /\\set\s+ECHO(?!\w)/.test(text))) {
        return true;
    }
    for (let index = 0; index < texts.length; index += 1) {
        const text = texts[index] ?? '';
        if (text.startsWith('--')) {
            const name = text.slice(2).split('=')[0] ?? '';
            if (name.startsWith('lo') || (name.length > 'echo-'.length && PSQL_ECHO_OPTIONS.some((option) => option.startsWith(name)))) {
                return true;
            }
        }
        else if (text.startsWith('-')) {
            for (const [at, letter] of [...text.slice(1)].entries()) {
                if ('aebL'.includes(letter)) {
                    return true;
                }
                if (PSQL_VALUED.includes(letter)) {
                    index += at === text.length - 2 ? 1 : 0;
                    break;
                }
            }
        }
    }
    return false;
}
/** True for a word a document shell runs as a script file: no option, no address such as `scheme://host`, a file extension. */
function isScriptWord(text) {
    return !text.startsWith('-') && !text.includes('://') && FILE_EXTENSION.test(text);
}
/** What a call reads on stdin, as far as the line shows it: a here-document, a file it redirects in, or what pipes to it. */
async function inputOf(run, runs, readIn) {
    const texts = run.stdin === undefined ? [] : [run.stdin.text];
    for (const redirection of run.redirections) {
        if (/^0?<$/.test(redirection.operator) && redirection.target !== undefined && !redirection.target.dynamic) {
            texts.push(...(await readAll([redirection.target.text], (path) => readIn(run.dir, path))));
        }
    }
    for (const source of runs.filter((other) => other.pipe?.into === run)) {
        if (source.program.string === true && !source.program.dynamic) {
            // `'DEL k' | kvcli`: a PowerShell statement that opens with a string is that text, piped in, not a program.
            texts.push(source.program.text);
            continue;
        }
        const words = source.args.filter((arg) => !arg.dynamic).map((arg) => arg.text);
        if (ECHOES.has(source.name)) {
            // printf and `echo -e` turn a written `\n` into a line break, so `printf 'GET a\nDEL b'` pipes two commands.
            texts.push(words.filter((word) => !/^-[a-z]+$/i.test(word)).join(' ').replace(/\\n/g, '\n'));
        }
        else if (FILE_PRINTERS.has(source.name)) {
            texts.push(...(await readAll(words.filter((word) => !word.startsWith('-')), (path) => readIn(source.dir, path))));
        }
    }
    return texts;
}
/** The text of a file a call names, read from where the call runs; undefined when that folder is unknown or it cannot be read. */
async function readAt(dir, path, home, readText) {
    const resolved = resolveDir(dir, path, home);
    return resolved === undefined ? undefined : readText(resolved);
}
async function readAll(paths, read) {
    const texts = [];
    for (const path of paths) {
        const text = await read(path);
        if (text !== undefined) {
            texts.push(text);
        }
    }
    return texts;
}
/** The writes a key-value client makes: the command it runs, a Lua script it evaluates, or the commands it reads on stdin. */
async function keyValueWrites(texts, input, read) {
    const scripts = optionValues(texts, ['--eval']);
    if (scripts.length > 0) {
        // `--eval trim.lua key , arg`: the words after the script are its keys and arguments, never a command.
        return (await readAll(scripts, read)).flatMap(luaWritesIn);
    }
    const at = skipOptions(texts, 0, KEY_VALUE_CLI_VALUED);
    const command = texts[at];
    if (command === undefined) {
        return input.flatMap(keyValueCommandWritesIn);
    }
    if (command.toUpperCase() === 'EVAL') {
        return luaWritesIn(texts[at + 1] ?? '');
    }
    return isKeyValueWrite(command) ? [command.toUpperCase()] : [];
}
/**
 * The writes node, tsx or ts-node makes: those of code it evaluates, or of the script it runs. An entrypoint writes
 * only with one of its apply flags among the script's words, whatever the script holds.
 */
async function nodeWrites(call, input, read, rules, write) {
    const fromInput = () => write(call.name, unique(input.flatMap((code) => clientWritesIn(code, rules))));
    const texts = call.args.map((arg) => arg.text);
    for (let index = 0; index < texts.length; index += 1) {
        const text = texts[index] ?? '';
        if (NODE_NO_SCRIPT.has(text)) {
            return [];
        }
        const code = NODE_CODE.has(text) ? texts[index + 1] : /^--(?:eval|print)=(.*)$/s.exec(text)?.[1];
        if (code !== undefined) {
            return write(`${call.name} ${text.split('=')[0] ?? text}`, clientWritesIn(code, rules));
        }
        if (NODE_VALUED.has(text)) {
            index += 1;
        }
        else if (text === '-') {
            return fromInput();
        }
        else if (!text.startsWith('-')) {
            return scriptWrites(call, index, read, rules, write);
        }
    }
    return fromInput();
}
async function scriptWrites(call, at, read, rules, write) {
    const script = call.args[at];
    if (script === undefined || script.dynamic) {
        return [];
    }
    const program = `${call.name} ${script.text}`;
    const entrypoint = rules.entrypoints.find((candidate) => endsWithPath(script.text, candidate.path));
    if (entrypoint !== undefined) {
        const words = call.args.slice(at + 1).map((arg) => arg.text);
        const flags = entrypoint.applyFlags.filter((flag) => words.some((word) => word === flag || word.startsWith(`${flag}=`)));
        return write(program, flags, true);
    }
    const text = await read(script.text);
    return text === undefined ? [] : write(program, clientWritesIn(text, rules));
}
/** True when `path` is `suffix` or ends with it as whole folders: `./scripts/fix.ts` and `/w/scripts/fix.ts` end with `scripts/fix.ts`. */
function endsWithPath(path, suffix) {
    const normal = (text) => text.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    const full = normal(path);
    const end = normal(suffix);
    return end !== '' && (full === end || full.endsWith(`/${end}`));
}
/** The values of the options in `names`: `--eval X`, `--eval=X`, and a short option's joined `-cX`. */
function optionValues(texts, names) {
    const values = [];
    texts.forEach((text, index) => {
        for (const name of names) {
            const next = texts[index + 1];
            if (text === name && next !== undefined) {
                values.push(next);
            }
            else if (name.startsWith('--') ? text.startsWith(`${name}=`) : text.startsWith(name) && text.length > name.length && name.length === 2) {
                values.push(text.slice(name.length + (name.startsWith('--') ? 1 : 0)));
            }
        }
    });
    return values;
}
function unique(names) {
    return [...new Set(names)];
}
