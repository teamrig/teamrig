import { runsOf, type LineRuns } from '../package-guard/programs.ts';
import { configWrite, GIT_VALUED_OPTIONS } from '../push-guard/invocations.ts';
import { programName, type Assignment } from '../push-guard/launchers.ts';
import { parseShell, type ShellDialect, type ShellWord } from '../push-guard/tokenizer.ts';

/**
 * Reads the settings of a line whose value is itself a command: a variable that names a pager, an editor or a prompt
 * helper, and git's own config, given for one run (`-c`, `--config-env`, `GIT_CONFIG_*`) or written (`git config`).
 * The walker keeps such a value as one word, yet git or another tool later hands it to a shell, so it is walked here as
 * a line of its own. A value only known when the line runs gives no command to read and passes, as such a program does.
 */

/** One command a setting's value holds: its text as a shell reads it, and what it runs. */
export interface SettingCommand {
  readonly text: string;
  readonly runs: LineRuns;
}

/**
 * The variables whose value a program runs: all of git's own, as most name a command and the rest hold no text that
 * reads as one, and any tool's pager, editor, browser or prompt helper (`GH_PAGER`, `SUDO_ASKPASS`). A fixed list of
 * names, since any other variable may hold prose that only starts like a command.
 */
const COMMAND_VARIABLE = /^(?:GIT_\w+|\w*(?:PAGER|EDITOR|BROWSER|ASKPASS)|VISUAL|LESSOPEN|LESSCLOSE|PROMPT_COMMAND)$/i;
/** The variables that hold git config values, where an alias leaves out the `git` before it. */
const CONFIG_VALUE_VARIABLE = /^GIT_CONFIG_VALUE_\d+$/i;
/** The variable that holds whole settings, each a quoted `key=value`. */
const CONFIG_LIST_VARIABLE = /^GIT_CONFIG_PARAMETERS$/i;

/** What may stand before the command in a value: git's `!` for a shell command, and `less`'s `|`, `||` and `-`. */
const COMMAND_MARK = /^\s*(?:!|\|{1,2}-?)/;

/** The commands that set the variables their `NAME=value` words name, for the rest of the shell. */
const ASSIGNING: ReadonlySet<string> = new Set(['export', 'declare', 'typeset', 'readonly', 'local']);
/** PowerShell's cmdlets that give an item, here one of the env drive, a value. */
const ITEM_SETTERS: ReadonlySet<string> = new Set(['set-item', 'si', 'new-item', 'ni']);
/** An env drive item, `Env:NAME` or `env:\NAME`, giving the name. */
const ENV_ITEM = /^env:[\\/]?(\w+)$/i;
/** .NET's setter with the name and value it is given as plain strings. */
const ENV_METHOD = /SetEnvironmentVariable\s*\(\s*(["'])(\w+)\1\s*,\s*(["'])([\s\S]*?)\3/i;
const ASSIGNED = /^(\w+)=([\s\S]*)$/;

/** A setting inside a setting's own command is read too, down to this depth. */
const MAX_DEPTH = 4;

/** Every command the settings of a line hold, those inside such a command included. */
export function settingCommands(runs: LineRuns, depth = 0): SettingCommand[] {
  if (depth >= MAX_DEPTH) return [];
  return settingTexts(runs).flatMap((text): SettingCommand[] => {
    // Only the programs matter to a reader of these, so the folder and home they would start in are left unknown.
    const inner = runsOf(text, { cwd: undefined, home: '', dialect: 'bash' });
    return [{ text, runs: inner }, ...settingCommands(inner, depth + 1)];
  });
}

function settingTexts(runs: LineRuns): string[] {
  const git = gitSettings(runs);
  const named = new Set(git.variables);
  const variables = assignments(runs).flatMap(({ name, value }): string[] => {
    if (CONFIG_LIST_VARIABLE.test(name)) return listedValues(value.text).flatMap(configTexts);
    if (CONFIG_VALUE_VARIABLE.test(name) || named.has(name.toLowerCase())) return configTexts(value.text);
    return COMMAND_VARIABLE.test(name) ? [commandText(value.text)] : [];
  });
  return [...new Set([...variables, ...git.values.flatMap(configTexts)])].filter((text) => text.trim() !== '');
}

function commandText(value: string): string {
  return value.replace(COMMAND_MARK, '');
}

/** What a git config value may run: itself, or git with its words when it is an alias with no `!`. The key is not asked, so no list of keys goes stale. */
function configTexts(value: string): string[] {
  const command = commandText(value);
  return command === value ? [value, `git ${value}`] : [command];
}

/** The values of `GIT_CONFIG_PARAMETERS`, which git reads as shell-quoted words: `'key'='value' 'key=value'`. */
function listedValues(text: string): string[] {
  return parseShell(text, 'bash').commands.flatMap(({ words }) => words.flatMap((word) => valueOf(word.text)));
}

/** What follows the first `=` of a `key=value`; nothing when it has none. */
function valueOf(setting: string): string[] {
  const at = setting.indexOf('=');
  return at < 0 ? [] : [setting.slice(at + 1)];
}

/** Every variable the line gives a value: for one program, for the rest of its shell, or for the user's later shells. */
function assignments(runs: LineRuns): Assignment[] {
  const commands = [
    ...runs.programs.map(({ program, args, dialect }) => ({ words: [program, ...args], dialect })),
    ...runs.bare.map(({ words, dialect }) => ({ words, dialect })),
  ];
  return [...runs.envEdits.flatMap(({ set }) => set), ...commands.flatMap(({ words, dialect }) => assignedBy(words, dialect))];
}

function assignedBy(words: readonly ShellWord[], dialect: ShellDialect): Assignment[] {
  const [head, ...args] = words;
  if (head === undefined) return [];
  const program = programName(head.text).toLowerCase();
  if (ASSIGNING.has(program)) return args.flatMap(assigned);
  // cmd's `set` takes the rest of its line as the value, spaces and all.
  if (program === 'set' && dialect === 'cmd') return assigned({ text: args.map((arg) => arg.text).join(' '), dynamic: args.some((arg) => arg.dynamic) });
  if (program === 'setx') return paired(args[0]?.text, args.slice(1));
  if (ITEM_SETTERS.has(program)) {
    const at = args.findIndex((arg) => ENV_ITEM.test(arg.text));
    return paired(ENV_ITEM.exec(args[at]?.text ?? '')?.[1], args.filter((arg, index) => index !== at && !arg.text.startsWith('-')));
  }
  const method = ENV_METHOD.exec(words.map((word) => word.text).join(' '));
  return method === null ? [] : [{ name: method[2] ?? '', value: { text: method[4] ?? '', dynamic: false } }];
}

function assigned(word: ShellWord): Assignment[] {
  const [, name, text] = ASSIGNED.exec(word.text) ?? [];
  return name === undefined || text === undefined ? [] : [{ name, value: { text, dynamic: word.dynamic } }];
}

function paired(name: string | undefined, values: readonly ShellWord[]): Assignment[] {
  return name === undefined ? [] : values.map((value) => ({ name, value }));
}

/** The config values the line's git runs are given or write, and the variables `--config-env` reads one from, in lower case. */
interface GitSettings {
  readonly values: string[];
  readonly variables: string[];
}

function gitSettings(runs: LineRuns): GitSettings {
  const settings: GitSettings = { values: [], variables: [] };
  for (const run of runs.programs) {
    if (run.name === 'git') addGitSettings(run.args, settings);
  }
  return settings;
}

function addGitSettings(args: readonly ShellWord[], settings: GitSettings): void {
  let index = 0;
  for (; args[index]?.text.startsWith('-') === true; index += 1) {
    const text = args[index]?.text ?? '';
    const joined = text.startsWith('--config-env=') ? text.slice('--config-env='.length) : undefined;
    const value = joined ?? (GIT_VALUED_OPTIONS.has(text) ? args[(index += 1)]?.text : undefined);
    if (value === undefined) continue;
    if (text === '-c') settings.values.push(...valueOf(value));
    // The name is what follows the last `=`, as git reads it, since a key's own middle part may hold one.
    if (text.startsWith('--config-env')) settings.variables.push(value.slice(value.lastIndexOf('=') + 1).toLowerCase());
  }
  const subcommand = args[index]?.text;
  const rest = args.slice(index + 1);
  if (subcommand === 'config') {
    const write = configWrite(rest);
    if (write?.kind === 'set') settings.values.push(write.value.text);
  }
  if (subcommand === 'clone') settings.values.push(...cloneSettings(rest));
}

/** The values `git clone -c key=value` writes into the new repository's config and already uses for the clone. */
function cloneSettings(args: readonly ShellWord[]): string[] {
  return args.flatMap(({ text }, index): string[] => {
    if (text === '-c' || text === '--config') return valueOf(args[index + 1]?.text ?? '');
    return text.startsWith('--config=') ? valueOf(text.slice('--config='.length)) : [];
  });
}
