/** A command line the CLI cannot act on: it prints the message and its command's usage, and exits 64. */
export class UsageError extends Error {
    name = 'UsageError';
    /** The command or group word the line named, when known, so only that command's usage is printed. */
    command;
    constructor(message, command) {
        super(message);
        this.command = command;
    }
}
/** Asks for the help of the command they follow, wherever a flag or word could stand: `set --help`, `inbox -h`. */
export const HELP_FLAGS = new Set(['--help', '-h']);
/** The first words that print the usage; the LLM guide documents them as `teamrig help`. */
export const HELP = new Set(['help', ...HELP_FLAGS]);
/** The first words that print the version; the LLM guide documents them as `teamrig version`. */
export const VERSION = new Set(['version', '--version', '-v']);
/**
 * The flags every command reads (#654): the caller and its team. A command that takes them for its own use lists them
 * in its flags; on any other, `runCli` checks them (src/cli/common-flags.ts) and the command ignores them.
 */
export const COMMON_FLAGS = ['session', 'team'];
/** The flag every `hook` command takes for the host's event name (`ParsedArgs.hostEvent`). */
export const HOST_EVENT_FLAG = 'host-event';
/** The flag every command takes for the host it runs under (`ParsedArgs.host`). */
export const HOST_FLAG = 'host';
/** The commands run as a host's hooks, which take `--host-event`. */
export function isHookCommand(command) {
    return command.startsWith('hook ');
}
/** Ends a command's own flags: every word after it belongs to the command line it runs. */
export const REST_MARKER = '--';
/**
 * What one line does, given its command's `declared` effect: a line of a `read` command that carries one of the
 * command's `writeSwitches` (`recall --rebuild`) is a `write`, so every rule on writes holds for it.
 */
export function effectOfLine(declared, writeSwitches, switches) {
    return declared === 'read' && writeSwitches.some((name) => switches.has(name)) ? 'write' : declared;
}
/**
 * The command a line names: three words when they form a command (a group word, then a two-word command), else two
 * (`inbox read`), else one; a group word before `--help`.
 */
function commandOf(argv, commandFlags, renamedCommands) {
    const [first = '', second, third] = argv;
    const pair = `${first} ${second ?? ''}`;
    const triple = `${pair} ${third ?? ''}`;
    if (third !== undefined && commandFlags[triple] !== undefined) {
        return { command: triple, tail: argv.slice(3) };
    }
    const renamedPair = second === undefined ? undefined : renamedCommands[pair];
    if (renamedPair !== undefined) {
        throw new UsageError(`${pair} was renamed: use ${renamedPair}`);
    }
    if (second !== undefined && commandFlags[pair] !== undefined) {
        return { command: pair, tail: argv.slice(2) };
    }
    if (commandFlags[first] !== undefined) {
        return { command: first, tail: argv.slice(1) };
    }
    if (first === '') {
        throw new UsageError('no command given');
    }
    const actions = Object.keys(commandFlags)
        .filter((name) => name.startsWith(`${first} `))
        .map((name) => name.slice(first.length + 1));
    if (actions.length === 0) {
        const renamed = renamedCommands[first];
        throw new UsageError(renamed === undefined ? `unknown command "${first}"` : `${first} was renamed: use ${renamed}`);
    }
    if (second !== undefined && HELP_FLAGS.has(second)) {
        return { command: first, tail: argv.slice(1) };
    }
    throw new UsageError(`${first} ${actions.join('|')}`, first);
}
/**
 * Splits `<command> [words] [--name value] [--switch]...`. Only the command's own flags and COMMON_FLAGS are
 * accepted, so a typo is refused instead of silently meaning nothing; every flag takes exactly one
 * value, except the command's switches, which take none. A renamed flag or command is refused with its
 * new name. `--help` or `-h` after the command stops the reading: the line asks for that command's help.
 * On a command that takes a command line, `--` ends the reading too: the words after it are its `rest`.
 */
export function parseArgs(argv, commandFlags, commandSwitches = {}, renamed = {}, restCommands = new Set()) {
    const renamedFlags = renamed.flags ?? {};
    const { command, tail } = commandOf(argv, commandFlags, renamed.commands ?? {});
    const allowed = commandFlags[command] ?? [];
    const switchable = commandSwitches[command] ?? [];
    const positionals = [];
    const flags = new Map();
    const common = new Map();
    const switches = new Set();
    // The flags a host writes into a command line, which no command reads itself: one value each, never in `flags`.
    const hostFlags = new Map();
    const hostFlagNamed = (name) => !allowed.includes(name) && (name === HOST_FLAG || (name === HOST_EVENT_FLAG && isHookCommand(command)));
    const parsed = (rest, restMarker = false) => ({
        command,
        positionals,
        flags,
        switches,
        rest,
        ...(restMarker ? { restMarker: true } : {}),
        help: false,
        common,
        hostEvent: hostFlags.get(HOST_EVENT_FLAG),
        host: hostFlags.get(HOST_FLAG),
    });
    for (let index = 0; index < tail.length; index += 1) {
        const token = tail[index] ?? '';
        if (HELP_FLAGS.has(token)) {
            return { command, positionals: [], flags: new Map(), switches: new Set(), rest: [], help: true, common: new Map() };
        }
        if (token === REST_MARKER && restCommands.has(command)) {
            return parsed(tail.slice(index + 1), true);
        }
        if (!token.startsWith('--')) {
            positionals.push(token);
            continue;
        }
        const name = token.slice(2);
        const renamed = renamedFlags[name];
        if (renamed !== undefined) {
            throw new UsageError(`${token} was renamed: use --${renamed}`, command);
        }
        if (switchable.includes(name)) {
            if (switches.has(name)) {
                throw new UsageError(`${token} is given twice`, command);
            }
            switches.add(name);
            continue;
        }
        const hostFlag = hostFlagNamed(name);
        if (!allowed.includes(name) && !COMMON_FLAGS.includes(name) && !hostFlag) {
            throw new UsageError(`${command} takes no ${token}`, command);
        }
        const value = tail[index + 1];
        if (value === undefined || value.startsWith('--')) {
            throw new UsageError(`${token} needs a value`, command);
        }
        if (hostFlag) {
            if (hostFlags.has(name)) {
                throw new UsageError(`${token} is given twice`, command);
            }
            hostFlags.set(name, value);
            index += 1;
            continue;
        }
        if (flags.has(name) || common.has(name)) {
            throw new UsageError(`${token} is given twice`, command);
        }
        (allowed.includes(name) ? flags : common).set(name, value);
        index += 1;
    }
    return parsed([]);
}
export function noPositionals(args) {
    const [extra] = args.positionals;
    if (extra !== undefined) {
        throw new UsageError(`unexpected "${extra}"`);
    }
}
/** The command's positional words, at least one, such as task ids. */
export function somePositionals(args, name) {
    if (args.positionals.length === 0) {
        throw new UsageError(`${args.command} needs <${name}>`);
    }
    return args.positionals;
}
/** The command's single positional word, such as a task id. */
export function onePositional(args, name) {
    const [value, extra] = args.positionals;
    if (value === undefined) {
        throw new UsageError(`${args.command} needs <${name}>`);
    }
    if (extra !== undefined) {
        throw new UsageError(`unexpected "${extra}"`);
    }
    return value;
}
export function requiredFlag(flags, name) {
    const value = flags.get(name);
    if (value === undefined) {
        throw new UsageError(`--${name} is required`);
    }
    return value;
}
