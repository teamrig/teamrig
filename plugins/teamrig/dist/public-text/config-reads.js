import { readOptions, subcommandOf } from "../package-guard/runners.js";
import { GIT_VALUED_OPTIONS } from "../push-guard/invocations.js";
/**
 * Which `git remote` and `git config` runs only show what they hold, for the public-text check (#3599 slice 2a): such
 * a run before a push leaves the push's place as it is. A form this file does not know counts as a change.
 */
const REMOTE_OPTIONS = new Set(['-v', '--verbose']);
const REMOTE_READS = new Set(['show', 'get-url']);
const CONFIG_READS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l']);
const CONFIG_READ_COMMANDS = new Set(['get', 'list']);
const CONFIG_VALUED = new Set(['-f', '--file', '--blob', '--type', '--default']);
/** The options that say which config is read, or how a value is shown. */
const CONFIG_PLAIN = new Set([
    ...['--global', '--system', '--local', '--worktree', '--includes', '--no-includes', '--bool', '--int', '--bool-or-int', '--path'],
    ...['-z', '--null', '--name-only', '--show-origin', '--show-scope'],
]);
/** A key by itself, which `git config` shows. The dot tells it from a command such as `edit`. */
const CONFIG_KEY = /^[\w-]+\.[\w./-]+$/;
/** True when `run` is a `git remote` or `git config` that only shows remotes or config. */
export function onlyShowsConfig({ name: program, args, stdinArgs }) {
    // `xargs` adds words of its own: a key that would be shown gets a value.
    if (program !== 'git' || stdinArgs) {
        return false;
    }
    const { name, rest } = subcommandOf(args, GIT_VALUED_OPTIONS);
    return (name === 'remote' && showsRemotes(rest)) || (name === 'config' && showsConfig(rest));
}
function showsRemotes(words) {
    const { flags, rest } = readOptions(words, new Set());
    const [action] = rest;
    return [...flags].every((flag) => REMOTE_OPTIONS.has(flag)) && (action === undefined || (!action.dynamic && REMOTE_READS.has(action.text)));
}
/** Git reads the options of `git config` up to the first other word only: `git config <key> --get` sets the key to `--get`. */
function showsConfig(words) {
    const { flags, rest } = readOptions(words, CONFIG_VALUED);
    const leading = words.slice(0, words.length - rest.length);
    if (!leading.every(isOneWord) || ![...flags].every((flag) => CONFIG_READS.has(flag) || CONFIG_VALUED.has(flag) || CONFIG_PLAIN.has(flag))) {
        return false;
    }
    const [first, ...more] = rest;
    if ([...flags].some((flag) => CONFIG_READS.has(flag))) {
        return true;
    }
    return first !== undefined && !first.dynamic && (CONFIG_READ_COMMANDS.has(first.text) || (more.length === 0 && CONFIG_KEY.test(first.text)));
}
/** True for a word the shell hands on as it stands: a glob, a brace list or a variable may become several, an option among them. */
function isOneWord({ text, dynamic }) {
    return !dynamic && !/[*?[{]/.test(text);
}
