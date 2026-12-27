import { Buffer } from 'node:buffer';
import { decodePrompt } from '../open/prompt.ts';
import { longOption, OPTION_TABLES, shortArgument, type OptionArgument, type OptionTable } from './option-tables.ts';
import { processStartWords } from './process-start.ts';
import { splitEnvString } from './program-split.ts';
import { assignedWords, isExpressionHead, parseShell, type ShellDialect, type ShellWord } from './tokenizer.ts';

/** A `NAME=value` a launcher sets in the environment of the program it starts. */
export interface Assignment {
  readonly name: string;
  readonly value: ShellWord;
}

/**
 * What one command changes in the environment, whatever it starts: the variables it sets for its program
 * (`NAME=value` before the program, `env NAME=value`) or for its own PowerShell session (`$env:NAME = value`), those
 * it removes (`env -u NAME`), and whether it starts the program with an empty environment (`env -i`, `env -`).
 */
export interface EnvEdits {
  readonly set: readonly Assignment[];
  readonly unset: readonly ShellWord[];
  readonly emptied: boolean;
}

/** What a launcher sets around the program it starts. */
interface Surroundings {
  /** Variables set for it, such as `GIT_DIR=x git push` or `env GIT_DIR=x git push`. */
  readonly env: readonly Assignment[];
  /** Folders it starts in, in order, such as `env -C dir` or `sudo -D dir`. */
  readonly chdirs: readonly ShellWord[];
  /** True when `teamrig queue` or `teamrig test` starts it, so it runs under the host lock. */
  readonly runner: boolean;
  /**
   * The words of the innermost teamrig runner that starts it, from its subcommand up to its `--`, such as
   * `queue --what check --task T1`: the step's own label, which only the runner's words hold. Undefined with no runner.
   */
  readonly runnerArgs: readonly ShellWord[] | undefined;
  /** True when a PowerShell assignment takes its output, as in `$x = Get-Content f`, so it never reaches the screen. */
  readonly captured: boolean;
  /** True when it runs as another user (`sudo`, `su`) or on another system or root (`wsl`, `chroot`), whose git config git then reads. */
  readonly otherConfig: boolean;
  /** True when a launcher may run it more than once (`xargs`, `entr`, `find -exec`), or return before it ends (`setsid`, cmd's `start`). */
  readonly loose?: boolean;
}

/** A program the command line starts, after every wrapper (`env`, `sudo`, `command`, ...) is read. */
export interface ProgramLaunch extends Surroundings {
  readonly kind: 'program';
  readonly program: ShellWord;
  readonly args: readonly ShellWord[];
  /** True when the program also gets arguments from stdin, as under `xargs`. */
  readonly stdinArgs: boolean;
}

/** A command line a shell runs: `bash -c`, `pwsh -Command`, `cmd /c`, `eval`, `Invoke-Expression`. */
export interface ScriptLaunch extends Surroundings {
  readonly kind: 'script';
  readonly script: ShellWord;
  readonly dialect: ShellDialect;
  /** True when it runs in the calling shell (`eval`, `Invoke-Expression`), so a `cd` in it stays. */
  readonly sameShell: boolean;
  /**
   * The command's own words the script is read from, whose quoted substitutions its shell runs as commands; none when
   * it comes from stdin. The command's other words (`x='...' bash -c 'echo ${x@P}'`, a positional `bash -c '...' _
   * '...'`) stay data the script may read again.
   */
  readonly from: readonly ShellWord[];
  /** True for a `trap` handler, which runs on its signal or as the shell ends, not where it stands. */
  readonly late?: true;
}

/**
 * A script file a shell runs (`bash x.sh`, `pwsh -File x.ps1`, `pwsh x.ps1`): the guards that follow a line read it as
 * starting nothing they can follow, and the secret guard reads the file for the credentials it reads (T3038).
 */
export interface FileLaunch extends Surroundings {
  readonly kind: 'file';
  readonly file: ShellWord;
  readonly dialect: ShellDialect;
  /** The command from the shell's word on: that, not a wrapper before it (`env -u X sh run`), is what the line starts (T1302). */
  readonly command: readonly ShellWord[];
}

/** The words of a command whose program, or teamrig subcommand, is only known when it runs. */
interface UnreadCommand {
  readonly program: ShellWord;
  readonly args: readonly ShellWord[];
  /** Set when it also gets arguments from stdin, as under `xargs`. */
  readonly stdinArgs?: true;
}

/** A command whose program or script cannot be read from the command line. */
export interface OpaqueLaunch {
  readonly kind: 'opaque';
  /** Why, as a phrase that completes "the guard cannot tell whether this command pushes: ...". */
  readonly reason: string;
  /** True when the doubt matters only on a command line that mentions a push. */
  readonly gated: boolean;
  /**
   * The command from its program word on, when a word that decides what it runs is only known when it runs: its
   * program (`$T exec approve R1`), or teamrig's subcommand (`teamrig "$G" approve R1`), which the exec guard refuses.
   */
  readonly command?: UnreadCommand;
  /** True when what it cannot read is the commands a shell takes from stdin, which a pipe into it may carry. */
  readonly stdinScript?: true;
  /** True when a subscript has no end among the words, so text the parser took for a comment may be part of the command. */
  readonly unendedSubscript?: true;
  /**
   * The script an `xargs -I` shell runs, a positional parameter in place of each replace string: what the line itself
   * shows of it. What stdin puts there may hold commands of its own, so the launch stays opaque.
   */
  readonly template?: ScriptLaunch;
}

/** What one simple command starts: nothing (a keyword line, an expression), a script file, a program, a script, or something unreadable. */
export type Launch = { readonly kind: 'nothing' } | FileLaunch | ProgramLaunch | ScriptLaunch | OpaqueLaunch;

/** How a wrapper such as `env`, `sudo` or `timeout` reads its options before the program it runs. */
interface WrapperSpec {
  /** Options that take a value: the next word, the rest of a short cluster (`-n5`), or `--option=value`. */
  readonly valued?: readonly string[];
  /** Options whose value is the folder the program starts in. */
  readonly chdir?: readonly string[];
  /**
   * Options that keep the caller's folder, for a wrapper that otherwise starts the program in a folder of its own
   * (`systemd-run --same-dir`); without one of them or a {@link chdir} option, the program's folder is unknown.
   */
  readonly sameDir?: readonly string[];
  /** Options that set the string a script's text holds in place of what stdin hands it (`xargs -I {}`), `{}` without a value. */
  readonly replace?: readonly string[];
  /** Options after which the wrapper runs nothing, such as `command -v`. */
  readonly inspect?: readonly string[];
  /** Options without which the wrapper runs nothing, such as `jobs -x`: with none of them it only lists. */
  readonly runs?: readonly string[];
  /** Options whose value is a command line split into words, such as `env -S`. */
  readonly split?: readonly string[];
  /** How many operands come before the program, such as `timeout`'s duration. */
  readonly leading?: number;
  /** The words before the program that set its environment rather than name it, such as `NAME=value`. */
  readonly assignments?: RegExp;
  /** Options whose value names a variable removed from the program's environment, such as `env -u`. */
  readonly unset?: readonly string[];
  /** Options that start the program with an empty environment, such as `env -i`. */
  readonly emptyEnv?: readonly string[];
  /** True when the program also gets arguments from stdin. */
  readonly stdinArgs?: boolean;
  /** True when a `-NUM` word is an option, such as nice's `-5`. */
  readonly numericOption?: boolean;
  /** True when it may run the program more than once, or return before it ends; see {@link Surroundings.loose}. */
  readonly loose?: boolean;
  /** Options with which alone it does, such as `sudo -b`. */
  readonly loosens?: readonly string[];
  /** Options that start it as another user or on another system, such as `setpriv --reuid`; see {@link Surroundings.otherConfig}. */
  readonly otherConfig?: readonly string[];
  /** Options without which it does so as well, such as `systemd-run --user`. */
  readonly ownConfig?: readonly string[];
}

/** PowerShell: an assignment target in the env drive, `$env:NAME` or `${env:NAME}`, naming the variable. */
const ENV_TARGET = /^\$(?:\{env:([^}]+)\}|env:([A-Za-z0-9_]+))/i;

const WRAPPERS: ReadonlyMap<string, WrapperSpec> = new Map<string, WrapperSpec>([
  ['command', { inspect: ['-v', '-V'] }],
  ['builtin', {}],
  // bash's `jobs -x` runs its command in the calling shell, each job spec in it swapped for a process group id.
  ['jobs', { runs: ['-x'] }],
  ['exec', { valued: ['-a'] }],
  ['nohup', {}],
  ['setsid', { loose: true }],
  ['busybox', {}],
  ['unbuffer', {}],
  ['chronic', {}],
  ['noglob', {}],
  ['nocorrect', {}],
  ['call', {}],
  ['time', { valued: ['-o', '-f', '--output', '--format'] }],
  ['nice', { valued: ['-n', '--adjustment'], numericOption: true }],
  ['ionice', { valued: ['-c', '-n', '-p', '-P', '-u', '--class', '--classdata', '--pid', '--pgid', '--uid'] }],
  [
    'env',
    {
      valued: ['-u', '--unset', '-a', '--argv0'],
      chdir: ['-C', '--chdir'],
      split: ['-S', '--split-string'],
      assignments: /=/,
      unset: ['-u', '--unset'],
      emptyEnv: ['-i', '--ignore-environment', '-'],
    },
  ],
  [
    'sudo',
    {
      valued: ['-u', '-g', '-h', '-p', '-C', '-r', '-t', '-U', '-T', '--user', '--group', '--host', '--prompt', '--close-from', '--role', '--type', '--other-user', '--command-timeout'],
      chdir: ['-D', '--chdir'],
      inspect: ['-l', '--list', '-e', '--edit', '-V', '--version', '-K', '--remove-timestamp', '-v', '--validate', '--help'],
      loosens: ['-b', '--background'],
      // sudo takes a word that starts with `/` as the program, whatever else it holds.
      assignments: /^(?!\/)[^=]*=/,
    },
  ],
  ['doas', { valued: ['-u', '-C'] }],
  ['timeout', { valued: ['-s', '-k', '--signal', '--kill-after'], leading: 1 }],
  ['stdbuf', { valued: ['-i', '-o', '-e', '--input', '--output', '--error'] }],
  [
    'xargs',
    {
      valued: ['-a', '-E', '-I', '-L', '-n', '-P', '-s', '-d', '--arg-file', '--max-lines', '--max-args', '--max-procs', '--max-chars', '--delimiter', '--process-slot-var'],
      replace: ['-I', '-i', '--replace'],
      stdinArgs: true,
      loose: true,
    },
  ],
  ['wsl', { valued: ['-d', '--distribution', '-u', '--user', '--shell-type', '--distribution-id'], chdir: ['--cd'] }],
  // Programs that run the command after their options, in another namespace, root, privilege set or systemd
  // unit, and tracers and schedulers (after a CPU mask or priority). In bash their options are read by their
  // own tables (see OPTION_TABLES); a spec here names only what changes how they start.
  ['nsenter', {}],
  ['chroot', { leading: 1 }],
  ['unshare', { chdir: ['-w', '--wd'], otherConfig: ['-R', '--root', '-S', '--setuid', '--clear-env'] }],
  // `--reset-env` sets the home folder anew, by the user's record, and `--clear-env` above leaves none.
  ['setpriv', { otherConfig: ['--reuid', '--ruid', '--euid', '--reset-env'] }],
  [
    'systemd-run',
    {
      chdir: ['--working-directory'],
      sameDir: ['--same-dir', '-d'],
      loose: true,
      otherConfig: ['--uid', '--system', '--host', '-H', '--machine', '-M', '--capsule', '-C', '--root-directory'],
      ownConfig: ['--user'],
    },
  ],
  ['runuser', {}],
  ['flock', { leading: 1 }],
  ['strace', {}],
  ['ltrace', {}],
  ['taskset', { leading: 1, inspect: ['-p', '--pid'] }],
  ['chrt', { leading: 1, inspect: ['-p', '--pid', '-m', '--max'] }],
]);

/**
 * Programs whose `-c` / `--command` option is a command line a shell
 * runs (`su -c`, `runuser user -c`, `flock f -c`, `script -c`), anywhere among their options.
 */
const COMMAND_OPTION_PROGRAMS: ReadonlySet<string> = new Set(['su', 'runuser', 'flock', 'script']);
/** `find`'s actions that run a command, ended by `;` or `+`. */
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
/** `find`'s actions that run their command in each found file's folder. */
const FIND_EXEC_IN_DIR: ReadonlySet<string> = new Set(['-execdir', '-okdir']);
/** A folder only known when the line runs, such as each found file's under `find -execdir`. */
const UNKNOWN_DIR: ShellWord = { text: '', dynamic: true };

const POSIX_SHELLS: ReadonlySet<string> = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish']);
const POWERSHELLS: ReadonlySet<string> = new Set(['pwsh', 'powershell', 'pwsh-preview']);
/** Bash options that take the next word as their value. */
const POSIX_SHELL_VALUED: ReadonlySet<string> = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']);

/** Programs that run a command as another user, or on another system or root, whatever their options. */
const CONFIG_CHANGERS: ReadonlySet<string> = new Set(['sudo', 'doas', 'su', 'runuser', 'wsl', 'chroot', 'nsenter']);
/** Bash's keywords before a command that starts as if they were not there. */
export const BASH_SKIPPED: ReadonlySet<string> = new Set(['!', '{', '}', 'then', 'else', 'elif', 'do', 'if', 'while', 'until', 'coproc']);
/** Keywords whose words are data, not a program: `for x in a b`, `case $x in`, or a block's end. */
const BASH_DATA: ReadonlySet<string> = new Set(['for', 'select', 'case', 'fi', 'done', 'esac']);
const PS_SKIPPED: ReadonlySet<string> = new Set(['if', 'elseif', 'else', 'while', 'do', 'until', 'try', 'finally', 'begin', 'process', 'end', 'clean', 'dynamicparam', 'return', 'throw', 'trap']);
const PS_DATA: ReadonlySet<string> = new Set(['foreach', 'for', 'switch', 'param', 'catch', 'data', 'class', 'enum', 'using', 'exit', 'break', 'continue']);
/** Keywords followed by a name that is not a program: `function deploy`. */
const NAMED_BLOCKS: ReadonlySet<string> = new Set(['function', 'filter', 'workflow', 'configuration']);
const CMD_SKIPPED: ReadonlySet<string> = new Set(['do', 'else']);
const CMD_DATA: ReadonlySet<string> = new Set(['for', 'rem', 'goto', 'set']);
const CMD_IF_TESTS: ReadonlySet<string> = new Set(['exist', 'defined', 'errorlevel', 'cmdextversion']);
const CMD_IF_OPERATORS: ReadonlySet<string> = new Set(['==', 'equ', 'neq', 'lss', 'leq', 'gtr', 'geq']);

/** `pwsh` / `powershell` options that take the next word as their value, by full name, and their short aliases. */
const PS_VALUED_NAMES: readonly string[] = ['executionpolicy', 'inputformat', 'outputformat', 'windowstyle', 'version', 'configurationname', 'configurationfile', 'custompipename', 'settingsfile', 'psconsolefile'];
const PS_VALUED_ALIASES: ReadonlySet<string> = new Set(['ex', 'ep', 'if', 'inp', 'of', 'o', 'w', 'v', 'config', 'settings']);

/** `Start-Process` parameters, by full name, with their aliases. */
const START_PROCESS_PARAMETERS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  ['filepath', ['path', 'pspath']],
  ['argumentlist', ['args']],
  ['workingdirectory', []],
  ['credential', []],
  ['redirectstandarderror', ['rse']],
  ['redirectstandardinput', ['rsi']],
  ['redirectstandardoutput', ['rso']],
  ['windowstyle', []],
  ['verb', []],
  ['environment', []],
  ['loaduserprofile', ['lup']],
  ['nonewwindow', ['nnw']],
  ['passthru', []],
  ['wait', []],
  ['usenewenvironment', []],
]);
const START_PROCESS_FLAGS: ReadonlySet<string> = new Set(['loaduserprofile', 'nonewwindow', 'passthru', 'wait', 'usenewenvironment']);
/** `start` options in cmd that take the next word as their value. */
const CMD_START_VALUED: ReadonlySet<string> = new Set(['/node', '/affinity', '/machine']);
/**
 * teamrig's subcommands that run a wrapped command (`queue`, `heavy`, `test`, `redact-exec`): `teamrig queue ... -- git push`.
 * `heavy`, the old name of `queue` (T1308), stays: teamrig refuses it now, but the week's transcripts the budget reads
 * for misses still hold it, and an older teamrig on the path would still run what it wraps, so the guards keep reading
 * that command.
 */
const TEAMRIG_RUNNERS: ReadonlySet<string> = new Set(['queue', 'heavy', 'test', 'redact-exec']);
/**
 * teamrig's subcommands that run the words after their first `--` as a command: the runners, and `pipeline`, whose
 * `pipeline freeze --while -- <command>` runs it in this process, outside the queue, so what it starts is judged as
 * if it ran alone but not marked `runner` (it holds no host lock). Any other `pipeline` subcommand refuses words after
 * `--`, so judging them refuses nothing that would run.
 */
const TEAMRIG_WRAPPERS: ReadonlySet<string> = new Set([...TEAMRIG_RUNNERS, 'pipeline']);
/**
 * The flags the kit launcher takes off the front of teamrig's words, each with the word after it (src/kit/launcher.ts
 * `ENTRY_FLAG` and `EVENT_FLAG`, not imported, so a guard loads no launcher code; a spec holds them equal).
 */
export const LAUNCHER_FLAGS: ReadonlySet<string> = new Set(['--launcher-entry', '--launcher-event']);
/** The shell Node's `spawn` starts with `shell: true`, which runs a teamrig runner's command given as one word. */
export const SPAWN_SHELL: ShellDialect = process.platform === 'win32' ? 'cmd' : 'bash';

/** How many wrappers deep one command may go before the guard stops reading it. */
const MAX_STEPS = 16;

const NOTHING: Launch = { kind: 'nothing' };
const STDIN_SCRIPT: OpaqueLaunch = { kind: 'opaque', reason: 'a shell reads its commands from stdin', gated: true, stdinScript: true };
/** What stands for an `xargs -I` replace string in a bash script: a parameter no line can assign, so every reader takes it as unknown. */
const REPLACED = '${1}';

/** A word whose text is known. */
export function staticWord(text: string): ShellWord {
  return { text, dynamic: false };
}

/**
 * The endings of the scripts a shell runs in its own process when a command names one: cmd does so after `call`. In cmd
 * one without `call` ends that shell, and one behind `cmd /c` has a shell of its own; both count as well. In bash only
 * `.` and `source` do so, whatever the file's name.
 */
const SHELL_SCRIPTS: Readonly<Record<ShellDialect, RegExp | undefined>> = { bash: undefined, powershell: /\.ps1$/i, cmd: /\.(?:bat|cmd)$/i };
/** The ending of a file no shell reads as a script; a word only known when the line runs may name one without it. */
const PROGRAM_FILE = /\.(?:exe|com)$/i;

/** The program a word names, as the guard compares it: the file name, lower case, without `.exe`, `.cmd`, `.bat` or `.com`. */
export function programName(text: string): string {
  const base = text.slice(Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1).toLowerCase();
  return base.replace(/\.(?:exe|cmd|bat|com)$/, '');
}

/** True when `name`, as {@link programName} gives it, is teamrig's: its launcher, or a PowerShell script named as it. */
export function isTeamrig(name: string): boolean {
  return name === 'teamrig' || name === 'teamrig.ps1';
}

/** True when `word` is one of the kit launcher's own flags. */
export function isLauncherFlag(word: ShellWord | undefined): boolean {
  return word !== undefined && !word.dynamic && LAUNCHER_FLAGS.has(word.text);
}

/**
 * The words teamrig's CLI gets of `words`: the kit launcher's own flags and their values taken off the front, as its
 * `readWords` does. A flag with no word after it stays, as there. A value only known when it runs may expand to
 * several words, the subcommand among them, so it stays as the first word: its reader finds the subcommand unknown.
 */
export function cliWords(words: readonly ShellWord[]): readonly ShellWord[] {
  let index = 0;
  while (index + 1 < words.length && isLauncherFlag(words[index])) {
    if (words[index + 1]?.dynamic === true) {
      return words.slice(index + 1);
    }
    index += 2;
  }
  return words.slice(index);
}

/** Whether a word names a shell. */
export function isShell(text: string): boolean {
  const name = programName(text);
  return POSIX_SHELLS.has(name) || POWERSHELLS.has(name);
}

/**
 * A bash assignment word: `NAME=value`, `NAME+=value`, `NAME[sub]=value` or `NAME[sub]+=value`. The subscript ends at
 * the first `]` a `=` or `+=` follows, as it may hold brackets of its own, or a quoted one whose quotes are gone here.
 */
const ASSIGNMENT = /^([A-Za-z_]\w*)(\[[\s\S]*?\]\+?|\+)?=/;
/** The start of a word that bash reads on to a closing bracket, over spaces and operators, in front of a command. */
const SUBSCRIPT_START = /^[A-Za-z_]\w*\[/;

/** The variable a bash assignment word sets; undefined for any other word. */
export function assignedName(text: string): string | undefined {
  return ASSIGNMENT.exec(text)?.[1];
}

/** True for a bash assignment word, whose value bash may read again. */
export function isAssignment(text: string): boolean {
  return ASSIGNMENT.test(text);
}

/** A bash command's words split at its program, as {@link leadingAssignments} reads them. */
export interface LeadingAssignments {
  /** The assignments in front, one word each; the words of a spaced subscript are joined into one. */
  readonly assignments: readonly ShellWord[];
  /** The words from the program on. */
  readonly rest: readonly ShellWord[];
  /** True when `rest` starts with a subscript whose end is not among the words, so where the program starts is unclear. */
  readonly unended: boolean;
}

/**
 * The assignments in front of a bash command. Bash reads `a[1 + 2]=x` as one word there, and as three among a
 * program's arguments, so the parser keeps three and only a reader of a command's start joins them.
 */
export function leadingAssignments(words: readonly ShellWord[]): LeadingAssignments {
  const assignments: ShellWord[] = [];
  let at = 0;
  for (let head = words[at]; head !== undefined; head = words[at]) {
    const count = subscriptWords(words, at);
    const word = count === 1 ? head : { text: words.slice(at, at + count).map(({ text }) => text).join(' '), dynamic: true };
    if (count === 0 || !isAssignment(word.text)) {
      // Joined words that make no assignment are a name no program has, so they are in doubt as well.
      return { assignments, rest: words.slice(at), unended: count !== 1 };
    }
    assignments.push(word);
    at += count;
  }
  return { assignments, rest: [], unended: false };
}

/** How many words from `at` on bash reads as one because a subscript opens in the first; 0 when none of them ends it. */
function subscriptWords(words: readonly ShellWord[], at: number): number {
  const head = words[at];
  if (head === undefined || !SUBSCRIPT_START.test(unquotedText(head))) {
    return 1;
  }
  let depth = 0;
  for (let index = at; index < words.length; index += 1) {
    for (const [bracket] of unquotedText(words[index] ?? head).matchAll(/[[\]]/g)) {
      depth += bracket === '[' ? 1 : -1;
      if (depth === 0) {
        return index - at + 1;
      }
    }
  }
  return 0;
}

/** A word's text without what is quoted in it; the whole text where the parser does not tell its parts. */
function unquotedText({ text, parts }: ShellWord): string {
  return parts === undefined ? text : parts.map((part) => (part.kind === 'text' && !part.quoted ? part.text : '')).join('');
}

/**
 * The assignment a word in front of a bash command makes; undefined for any other word. What `+=` or a subscript
 * leaves in the variable hangs on what it held before, so that value is only known when the line runs.
 */
function shellAssignment(word: ShellWord): Assignment | undefined {
  const [written, name, partial] = ASSIGNMENT.exec(word.text) ?? [];
  if (written === undefined || name === undefined) {
    return undefined;
  }
  return { name, value: { text: word.text.slice(written.length), dynamic: word.dynamic || partial !== undefined } };
}

/**
 * The assignment a word makes among a launcher's arguments, where `takes` tells the words it reads as one; undefined
 * for any other word. No shell reads these, so everything before the first `=` is the name (`env A+=x` sets `A+`).
 * A word only known when it runs counts only when it is sure to hold a name and a `=`, as it may be the program.
 */
function argumentAssignment(word: ShellWord, takes: RegExp): Assignment | undefined {
  if (!(word.dynamic ? isAssignment(word.text) : takes.test(word.text))) {
    return undefined;
  }
  const equals = word.text.indexOf('=');
  return { name: word.text.slice(0, equals), value: { text: word.text.slice(equals + 1), dynamic: word.dynamic } };
}

/** An assignment as the `NAME=value` word a bash line writes it in. */
export function assignmentWord({ name, value }: Assignment): ShellWord {
  return { text: `${name}=${value.text}`, dynamic: value.dynamic };
}

/** su, runuser or script's words as {@link permutedOptions} reads them. */
interface PermutedOptions {
  command?: { readonly value: ShellWord; readonly word: ShellWord } | null;
  user?: ShellWord;
  readonly operands: ShellWord[];
}

/** The `-c` / `--command` / `--session-command` options of su, runuser and script: a command line a shell runs. */
const COMMAND_OPTIONS: ReadonlySet<string> = new Set(['-c', '--command', '--session-command']);

/**
 * su, runuser or script's words as their getopt reads them, which takes options anywhere before `--`: the last
 * `-c` command line with the word it is read from (null when its value is missing), the `-u` user (runuser), and the
 * operands in order. Undefined when a word is an option the program does not have.
 */
function permutedOptions(table: OptionTable, args: readonly ShellWord[]): PermutedOptions | undefined {
  const read: PermutedOptions = { operands: [] };
  // `word` is the argument `value` is read from: the option's own word for an attached value (`-cX`, `--command=X`).
  const take = (option: string, value: ShellWord | null, word: ShellWord | null = value): void => {
    if (COMMAND_OPTIONS.has(option)) {
      read.command = value === null || word === null ? null : { value, word };
    } else if ((option === '-u' || option === '--user') && value !== null) {
      read.user = value;
    }
  };
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index] ?? staticWord('');
    const text = word.text;
    if (text === '--') {
      read.operands.push(...args.slice(index + 1));
      break;
    }
    if (/^--[^-]/.test(text)) {
      const equals = text.indexOf('=');
      const found = longOption(table, (equals === -1 ? text : text.slice(0, equals)).slice(2));
      if (found.kind !== 'known') {
        return undefined;
      }
      if (equals !== -1 && found.argument !== 'none') {
        take(`--${found.name}`, { text: text.slice(equals + 1), dynamic: word.dynamic }, word);
      } else if (found.argument === 'required') {
        index += 1;
        take(`--${found.name}`, args[index] ?? null);
      }
    } else if (text.startsWith('-') && text !== '-') {
      for (let at = 1; at < text.length; at += 1) {
        const argument = shortArgument(table, text.charAt(at));
        if (argument === undefined) {
          return undefined;
        }
        if (argument !== 'none') {
          const rest = at + 1 < text.length ? { text: text.slice(at + 1), dynamic: word.dynamic } : undefined;
          if (rest === undefined && argument === 'required') {
            index += 1;
          }
          if (rest === undefined) {
            take(`-${text.charAt(at)}`, argument === 'required' ? (args[index] ?? null) : null);
          } else {
            take(`-${text.charAt(at)}`, rest, word);
          }
          break;
        }
      }
    } else {
      read.operands.push(word);
    }
  }
  return read;
}

/**
 * Joins words into one command line; for cmd a word with a blank, or an empty one, is quoted, as the caller's process
 * start would. PowerShell and Git Bash quote nothing else, so cmd reads a `^`, `&` or `|` in a word as its own
 * escape or separator (T5366 R7).
 */
function joinWords(words: readonly ShellWord[], quote: boolean): ShellWord {
  const text = words.map((word) => (quote && words.length > 1 && /^$|\s/.test(word.text) ? `"${word.text}"` : word.text)).join(' ');
  return { text, dynamic: words.some((word) => word.dynamic) };
}

/** A step of reading a command: either the launch it ends in, or the words left to read. */
type Step = Launch | { readonly kind: 'next'; readonly words: readonly ShellWord[] };

/**
 * Reads what one simple command starts, seeing through keywords (`if`, `do`, `then`), environment prefixes,
 * wrappers (`command`, `env`, `sudo`, `nohup`, `timeout`, `xargs`, `wsl`, ...), the PowerShell call operator
 * and `Start-Process`, shells handed a command line (`bash -c`, `pwsh -Command` or `-EncodedCommand`,
 * `cmd /c`, `eval`, `Invoke-Expression`) and teamrig's runners (`teamrig queue -- ...`). One reader per command, since it collects that command's
 * environment and folders.
 */
class LaunchReader {
  private readonly env: Assignment[] = [];
  /** The variables a wrapper removes from the environment (`env -u NAME`). */
  private readonly unsets: ShellWord[] = [];
  /** True once a wrapper empties the environment (`env -i`). */
  private emptied = false;
  /**
   * The variables a PowerShell assignment sets in the shell's own environment (`$env:NAME = ...`): every later command
   * of the shell gets them, but not the program on its right side, which only feeds the value.
   */
  private readonly shellSets: Assignment[] = [];
  private readonly chdirs: ShellWord[] = [];
  private readonly dialect: ShellDialect;
  /** What the command reads on stdin from the line itself: a heredoc's body or a here-string. */
  private readonly stdin: ShellWord | undefined;
  private stdinArgs = false;
  /** The string an `xargs -I` script holds in place of what stdin hands it; see {@link posixShell}. */
  private replace: string | undefined;
  /** True once a word is known to name a program, so PowerShell cannot read it as an expression. */
  private called = false;
  /** True once a teamrig runner is read: what it starts runs under the host lock. */
  private runner = false;
  /** The last teamrig runner's words up to its `--`; see {@link Surroundings.runnerArgs}. */
  private runnerArgs: readonly ShellWord[] | undefined;
  /** True once a PowerShell assignment is read: its right side's output goes into a variable. */
  private captured = false;
  /** True once a launcher that brings another git config is read. */
  private otherConfig = false;
  /** True once a launcher is read that may run its program more than once, or return before it ends. */
  private loose = false;
  /** The script files read so far that the shell runs in its own process; see {@link SHELL_SCRIPTS}. */
  readonly shellScripts: ShellWord[] = [];

  constructor(dialect: ShellDialect, stdin: ShellWord | undefined) {
    this.dialect = dialect;
    this.stdin = stdin;
  }

  /** What the command read so far changes in the environment of what it starts, or of the shell's later commands. */
  edits(): EnvEdits {
    return { set: [...this.env, ...this.shellSets], unset: this.unsets, emptied: this.emptied };
  }

  read(words: readonly ShellWord[]): Launch {
    let rest = words;
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const next = this.step(rest);
      if (next.kind !== 'next') {
        return next;
      }
      rest = next.words;
    }
    return { kind: 'opaque', reason: 'wrappers nest too deep to read', gated: true };
  }

  private step(words: readonly ShellWord[]): Step {
    const head = words[0];
    if (head === undefined) {
      return NOTHING;
    }
    if (!head.dynamic && !this.called) {
      const keyword = this.keyword(words, head.text);
      if (keyword !== undefined) {
        return keyword;
      }
    }
    if (this.dialect === 'bash') {
      const { assignments, rest, unended } = leadingAssignments(words);
      this.env.push(...assignments.flatMap((word) => shellAssignment(word) ?? []));
      if (unended) {
        return { kind: 'opaque', reason: 'where the subscript in front of the program ends is unclear', gated: true, unendedSubscript: true };
      }
      if (assignments.length > 0) {
        return { kind: 'next', words: rest };
      }
    }
    if (this.dialect === 'powershell' && !head.dynamic && (head.text === '&' || head.text === '.') && !this.called) {
      this.called = true;
      return { kind: 'next', words: words.slice(1) };
    }
    if (this.dialect === 'powershell' && !this.called) {
      const started = processStartWords(words);
      if (started !== undefined) {
        this.called = true;
        this.loose = true;
        return started.length === 0 ? NOTHING : { kind: 'next', words: started };
      }
    }
    if (head.dynamic || (this.dialect === 'powershell' && !this.called && isExpressionHead(head))) {
      return this.dynamicHead(words, head);
    }
    return this.named(programName(head.text), words.slice(1), head);
  }

  /** A keyword at a command's start: skipped, a line of data, or a named block. */
  private keyword(words: readonly ShellWord[], text: string): Step | undefined {
    const lower = this.dialect === 'bash' ? text : text.toLowerCase();
    if (NAMED_BLOCKS.has(lower) && this.dialect !== 'cmd') {
      return { kind: 'next', words: words.slice(2) };
    }
    switch (this.dialect) {
      case 'bash':
        return BASH_SKIPPED.has(lower) ? { kind: 'next', words: words.slice(1) } : BASH_DATA.has(lower) ? NOTHING : undefined;
      case 'powershell':
        return PS_SKIPPED.has(lower) ? { kind: 'next', words: words.slice(1) } : PS_DATA.has(lower) ? NOTHING : undefined;
      case 'cmd':
        if (lower === 'if') {
          return cmdIf(words.slice(1));
        }
        return CMD_SKIPPED.has(lower) ? { kind: 'next', words: words.slice(1) } : CMD_DATA.has(lower) ? NOTHING : undefined;
    }
  }

  /**
   * A first word only known when it runs. In PowerShell it is an expression unless it was called: an
   * assignment (`$x = git push`, `$h.a = git push`, `$p, $q = git push`) runs its right side.
   */
  private dynamicHead(words: readonly ShellWord[], head: ShellWord): Step {
    if (this.dialect !== 'powershell' || this.called) {
      this.noteScript(head);
      return { kind: 'opaque', reason: 'the program it runs is only known when it runs', gated: true, command: this.unread(head, words.slice(1)) };
    }
    const right = assignedWords(words);
    if (right === undefined) {
      return NOTHING;
    }
    const variable = ENV_TARGET.exec(head.text.replace(/^(?:\[[^\]]+\])+/, ''));
    const name = variable?.[1] ?? variable?.[2];
    if (name !== undefined) {
      this.shellSets.push({ name, value: right[0] ?? staticWord('') });
    }
    this.captured = true;
    return { kind: 'next', words: right };
  }

  private noteScript(head: ShellWord): void {
    const scripts = SHELL_SCRIPTS[this.dialect];
    if (scripts !== undefined && (head.dynamic ? !PROGRAM_FILE.test(head.text) : scripts.test(head.text))) {
      this.shellScripts.push(head);
    }
  }

  /** The words an opaque launch keeps, with whether a wrapper read so far adds more from stdin. */
  private unread(program: ShellWord, args: readonly ShellWord[]): UnreadCommand {
    return this.stdinArgs ? { program, args, stdinArgs: true } : { program, args };
  }

  private named(name: string, args: readonly ShellWord[], head: ShellWord): Step {
    this.otherConfig ||= CONFIG_CHANGERS.has(name);
    this.noteScript(head);
    // A `-c` command line, `find -exec`, and `trap`'s handler.
    const commanded = this.dialect === 'bash' && COMMAND_OPTION_PROGRAMS.has(name) ? this.commandOption(name, args) : undefined;
    if (commanded !== undefined) {
      return commanded;
    }
    const found = this.dialect === 'bash' && name === 'find' ? this.findExec(args) : undefined;
    if (found !== undefined) {
      return found;
    }
    if (this.dialect === 'bash' && name === 'trap') {
      const handler = args.find((arg) => arg.text !== '--');
      const first = args[0]?.text ?? '';
      if (handler !== undefined && first !== '-l' && first !== '-p' && handler.text !== '-' && handler.text !== '' && args.length >= 2) {
        return { ...this.script(handler, 'bash', true, [handler]), late: true };
      }
    }
    if (this.dialect === 'bash' && name === 'entr') {
      return this.entr(args);
    }
    const wrapper = WRAPPERS.get(name);
    if (wrapper !== undefined) {
      this.called = true;
      return this.wrapper(name, wrapper, args);
    }
    if (POSIX_SHELLS.has(name)) {
      return this.posixShell(head, args);
    }
    if (POWERSHELLS.has(name)) {
      return this.powerShell(name, head, args);
    }
    if (name === 'cmd') {
      return this.cmd(args);
    }
    if (name === 'eval' && this.dialect === 'bash') {
      return args.length === 0 ? NOTHING : this.script(joinWords(args, false), 'bash', true, args);
    }
    if ((name === 'invoke-expression' || name === 'iex') && this.dialect === 'powershell') {
      const script = args.find((arg) => !arg.text.startsWith('-'));
      // With no script of its own it runs what the pipeline hands it: `'...' | iex`.
      return script === undefined ? this.fromStdin('powershell') : this.script(script, 'powershell', true, [script]);
    }
    if (this.dialect === 'powershell' && (name === 'start-process' || name === 'saps' || name === 'start')) {
      return this.startProcess(args);
    }
    if (this.dialect !== 'powershell' && name === 'start') {
      return this.cmdStart(args);
    }
    if (isTeamrig(name)) {
      return this.teamrig(cliWords(args), head);
    }
    return { kind: 'program', program: head, args, env: this.env, chdirs: this.chdirs, stdinArgs: this.stdinArgs, runner: this.runner, runnerArgs: this.runnerArgs, captured: this.captured, otherConfig: this.otherConfig, loose: this.loose };
  }

  /**
   * The command su, runuser, flock or script runs from its words, or undefined to read the program as usual (a
   * flock that runs a program, a script that runs none). su and runuser hand a `-c` line, else the words after the
   * user, to the user's shell; `runuser -u user cmd` runs `cmd`; flock takes `-c` only as the word after its lock
   * file, so a later `-c` belongs to the program it runs.
   */
  private commandOption(name: string, args: readonly ShellWord[]): Step | undefined {
    const table = OPTION_TABLES.get(name);
    if (table === undefined) {
      return undefined;
    }
    const missing: Step = { kind: 'opaque', reason: `${name} -c runs a command line only known when it runs`, gated: true };
    if (name === 'flock') {
      const lockFile = this.firstOperand(table, args);
      if (lockFile === undefined) {
        return { kind: 'opaque', reason: 'flock gets an option the guard does not know, so the program it runs is unclear', gated: true };
      }
      const option = args[lockFile + 1]?.text;
      if (option !== '-c' && option !== '--command') {
        return undefined;
      }
      const command = args[lockFile + 2];
      return command === undefined ? missing : this.script(command, 'bash', false, [command]);
    }
    const read = permutedOptions(table, args);
    if (read === undefined) {
      return { kind: 'opaque', reason: `${name} gets an option the guard does not know, so the command it runs is unclear`, gated: true };
    }
    if (read.command === null) {
      return missing;
    }
    if (read.command !== undefined) {
      // runuser refuses -u with -c; the guard reads both rather than guess which one runs.
      return name === 'runuser' && read.user !== undefined ? { kind: 'opaque', reason: 'runuser gets both -u and -c', gated: true } : this.script(read.command.value, 'bash', false, [read.command.word]);
    }
    if (name === 'script') {
      return undefined;
    }
    if (name === 'runuser' && read.user !== undefined) {
      return read.operands.length === 0 ? NOTHING : { kind: 'next', words: read.operands };
    }
    // The words after the user are the shell's own arguments: `su root -- -c X` runs `sh -c X`. A leading `-`
    // operand asks for a login shell and comes before the user.
    const operands = read.operands[0]?.text === '-' ? read.operands.slice(1) : read.operands;
    return operands.length > 1 ? { kind: 'next', words: [staticWord('sh'), ...operands.slice(1)] } : NOTHING;
  }

  /** The index of the first operand among `args` as a `+` getopt with `table` reads them; undefined on an option it lacks. */
  private firstOperand(table: OptionTable, args: readonly ShellWord[]): number | undefined {
    for (let index = 0; index < args.length; index += 1) {
      const text = args[index]?.text ?? '';
      if (text === '--') {
        return index + 1;
      }
      if (/^--[^-]/.test(text)) {
        const found = longOption(table, text.split('=')[0]?.slice(2) ?? '');
        if (found.kind !== 'known') {
          return undefined;
        }
        index += found.argument === 'required' && !text.includes('=') ? 1 : 0;
      } else if (text.startsWith('-') && text !== '-') {
        for (let at = 1; at < text.length; at += 1) {
          const argument = shortArgument(table, text.charAt(at));
          if (argument === undefined) {
            return undefined;
          }
          if (argument !== 'none') {
            index += argument === 'required' && at + 1 === text.length ? 1 : 0;
            break;
          }
        }
      } else {
        return index;
      }
    }
    return args.length;
  }

  /**
   * `entr [-acdnprz] cmd args` runs `cmd args` at once and on each change of the files it reads on stdin; with `-s`
   * it hands its one command word to the user's shell. Its options take no values.
   */
  private entr(args: readonly ShellWord[]): Step {
    let index = 0;
    let shell = false;
    for (; index < args.length; index += 1) {
      const text = args[index]?.text ?? '';
      if (text === '--') {
        index += 1;
        break;
      }
      if (!/^-[a-z]+$/.test(text)) {
        break;
      }
      shell ||= text.includes('s');
    }
    const command = args[index];
    if (command === undefined) {
      return NOTHING;
    }
    this.loose = true;
    return shell ? this.script(command, 'bash', false, [command]) : { kind: 'next', words: args.slice(index) };
  }

  /**
   * `find ... -exec cmd args ;` runs `cmd args` for each file: the
   * words of its one command. More than one command is a doubt, as one launch names one program. Undefined for a
   * find that runs no command, which is the program `find` itself.
   */
  private findExec(args: readonly ShellWord[]): Step | undefined {
    const starts = args.flatMap((arg, index) => (FIND_EXEC.has(arg.text) ? [index] : []));
    const start = starts[0];
    if (start === undefined) {
      return undefined;
    }
    if (starts.length > 1) {
      return { kind: 'opaque', reason: 'find runs more than one command', gated: true };
    }
    if (FIND_EXEC_IN_DIR.has(args[start]?.text ?? '')) {
      this.chdirs.push(UNKNOWN_DIR);
    }
    this.loose = true;
    const rest = args.slice(start + 1);
    const end = rest.findIndex((arg) => arg.text === ';' || arg.text === '+');
    return { kind: 'next', words: end === -1 ? rest : rest.slice(0, end) };
  }

  private script(script: ShellWord, dialect: ShellDialect, sameShell: boolean, from: readonly ShellWord[]): ScriptLaunch {
    return { kind: 'script', script, dialect, sameShell, from, env: this.env, chdirs: this.chdirs, runner: this.runner, runnerArgs: this.runnerArgs, captured: this.captured, otherConfig: this.otherConfig, loose: this.loose };
  }

  private file(file: ShellWord, dialect: ShellDialect, command: readonly ShellWord[]): FileLaunch {
    return { kind: 'file', file, dialect, command, env: this.env, chdirs: this.chdirs, runner: this.runner, runnerArgs: this.runnerArgs, captured: this.captured, otherConfig: this.otherConfig };
  }

  /**
   * A shell that reads its commands from stdin runs the heredoc or here-string the line gives it, in a shell
   * of its own. Without one, or under `xargs`, which feeds stdin to the arguments, the commands are unknown.
   */
  private fromStdin(dialect: ShellDialect): Step {
    return this.stdin === undefined || this.stdinArgs ? STDIN_SCRIPT : this.script(this.stdin, dialect, false, []);
  }

  /**
   * Reads a wrapper's options, getopt style, and returns the words of the program it runs. A program with an
   * {@link OPTION_TABLES} entry is read by its own table: a long option by its unique prefix, and an option the
   * table lacks is a doubt, as its value word could be taken for the program.
   */
  private wrapper(name: string, spec: WrapperSpec, args: readonly ShellWord[]): Step {
    this.stdinArgs ||= spec.stdinArgs === true;
    this.loose ||= spec.loose === true;
    const table: OptionTable | undefined = this.dialect === 'bash' ? OPTION_TABLES.get(name) : undefined;
    const unknown: Step = { kind: 'opaque', reason: `${name} gets an option the guard does not know, so the program it runs is unclear`, gated: true };
    const has = (list: readonly string[] | undefined, option: string): boolean => list?.includes(option) === true;
    const takesValue = (option: string): boolean => has(spec.valued, option) || has(spec.chdir, option) || has(spec.split, option);
    let leading = spec.leading ?? 0;
    // A wrapper that starts the program in a folder of its own keeps the caller's only by an option that says so.
    let ownDir = spec.sameDir !== undefined;
    let otherConfig = spec.ownConfig !== undefined;
    // A word only known when it runs may be the option that makes it run, so it counts as one.
    let running = spec.runs === undefined;
    let index = 0;
    const assigns = (word: ShellWord | undefined): boolean => {
      const assignment = word === undefined || spec.assignments === undefined ? undefined : argumentAssignment(word, spec.assignments);
      if (assignment !== undefined) {
        this.env.push(assignment);
      }
      return assignment !== undefined;
    };
    for (; index < args.length; index += 1) {
      const word = args[index] ?? staticWord('');
      const text = word.text;
      running ||= word.dynamic;
      if (text === '--') {
        // `--` ends the options alone: env still takes the assignments after it.
        do {
          index += 1;
        } while (assigns(args[index]));
        break;
      }
      if (has(spec.emptyEnv, text)) {
        this.emptied = true;
        continue;
      }
      let option: string | undefined;
      let value: ShellWord | undefined;
      if (/^--[^-]/.test(text)) {
        const equals = text.indexOf('=');
        option = equals === -1 ? text : text.slice(0, equals);
        let argument: OptionArgument = takesValue(option) ? 'required' : 'none';
        if (table !== undefined) {
          const found = longOption(table, option.slice(2));
          if (found.kind !== 'known') {
            return unknown;
          }
          option = `--${found.name}`;
          argument = found.argument;
        }
        running ||= has(spec.runs, option);
        this.loose ||= has(spec.loosens, option);
        if (equals !== -1 && argument !== 'none') {
          value = { text: text.slice(equals + 1), dynamic: word.dynamic };
        } else if (argument === 'required') {
          value = args[(index += 1)];
        }
      } else if (text.startsWith('-') && !(spec.numericOption === true && /^-\d+$/.test(text))) {
        for (let at = 1; at < text.length; at += 1) {
          const short = `-${text.charAt(at)}`;
          if (has(spec.inspect, short)) {
            return NOTHING;
          }
          this.emptied ||= has(spec.emptyEnv, short);
          running ||= has(spec.runs, short);
          this.loose ||= has(spec.loosens, short);
          ownDir &&= !has(spec.sameDir, short);
          const argument = table === undefined ? (takesValue(short) ? 'required' : 'none') : shortArgument(table, text.charAt(at));
          if (argument === undefined) {
            return unknown;
          }
          if (argument !== 'none') {
            const rest = at + 1 < text.length ? { text: text.slice(at + 1), dynamic: word.dynamic } : undefined;
            option = short;
            value = rest ?? (argument === 'required' ? args[(index += 1)] : undefined);
            break;
          }
        }
      } else if (spec.numericOption === true && /^-\d+$/.test(text)) {
        continue;
      } else if (assigns(word)) {
        continue;
      } else if (leading > 0) {
        leading -= 1;
        continue;
      } else {
        break;
      }
      if (option !== undefined && has(spec.inspect, option)) {
        return NOTHING;
      }
      this.otherConfig ||= option !== undefined && has(spec.otherConfig, option);
      otherConfig &&= option === undefined || !has(spec.ownConfig, option);
      if (option !== undefined && value !== undefined && has(spec.chdir, option)) {
        this.chdirs.push(value);
        ownDir = false;
      }
      if (option !== undefined && has(spec.sameDir, option)) {
        ownDir = false;
      }
      if (option !== undefined && has(spec.replace, option)) {
        this.replace = value === undefined || value.text === '' ? '{}' : value.text;
      }
      if (option !== undefined && value !== undefined && has(spec.unset, option)) {
        this.unsets.push(value);
      }
      if (option !== undefined && value !== undefined && has(spec.split, option)) {
        if (value.dynamic) {
          return { kind: 'opaque', reason: 'env -S splits a command line only known when it runs', gated: true };
        }
        const split = splitEnvString(value.text);
        if (split.kind === 'refused') {
          return { kind: 'opaque', reason: split.reason, gated: true };
        }
        // GNU env puts the split words in place of -S and reads its options on from there, so they may hold more.
        return this.wrapper(name, spec, [...split.words, ...args.slice(index + 1)]);
      }
    }
    if (!running) {
      return NOTHING;
    }
    this.otherConfig ||= otherConfig;
    if (ownDir) {
      this.chdirs.push(UNKNOWN_DIR);
    }
    return { kind: 'next', words: args.slice(index + leading) };
  }

  /** `sh`, `bash`, `zsh`, ...: `-c` runs the first operand as a script; with no operand, or `-s`, they read stdin; otherwise they run a script file. */
  private posixShell(head: ShellWord, args: readonly ShellWord[]): Step {
    let command = false;
    let stdin = false;
    let index = 0;
    for (; index < args.length; index += 1) {
      const text = args[index]?.text ?? '';
      if (text === '--' || text === '-') {
        index += 1;
        break;
      }
      if (POSIX_SHELL_VALUED.has(text)) {
        index += 1;
      } else if (/^[-+][A-Za-z]+$/.test(text)) {
        command ||= text.startsWith('-') && text.includes('c');
        stdin ||= text.startsWith('-') && text.includes('s');
      } else if (!text.startsWith('--')) {
        break;
      }
    }
    const operand = args[index];
    if (command) {
      // Under xargs, a script that is one word without a blank, such as `{}`, is a placeholder
      // for what stdin hands it: `echo X | xargs -I{} sh -c {}`; so is one that holds the replace string.
      if (this.stdinArgs && (operand === undefined || !/\s/.test(operand.text))) {
        return STDIN_SCRIPT;
      }
      if (operand === undefined) {
        return NOTHING;
      }
      if (this.replace !== undefined && operand.text.includes(this.replace)) {
        const text = operand.text.replaceAll(this.replace, () => REPLACED);
        return { ...STDIN_SCRIPT, template: this.script({ text, dynamic: true }, 'bash', false, [operand]) };
      }
      return this.script(operand, 'bash', false, [operand]);
    }
    return operand === undefined || stdin ? this.fromStdin('bash') : this.file(operand, 'bash', [head, ...args]);
  }

  /**
   * `pwsh` and `powershell`: `-Command` runs the rest of the line, `-EncodedCommand` a base64 UTF-16LE script,
   * `-File` a script file; a first operand is a command for Windows PowerShell and a file for pwsh. Options
   * may be abbreviated and start with `-`, `--` or `/`.
   */
  private powerShell(name: string, head: ShellWord, args: readonly ShellWord[]): Step {
    const command = [head, ...args];
    for (let index = 0; index < args.length; index += 1) {
      const word = args[index] ?? staticWord('');
      if (word.text === '-') {
        return this.fromStdin('powershell');
      }
      const option = powerShellOption(word.text);
      if (option === undefined) {
        return name === 'powershell' ? this.script(joinWords(args.slice(index), false), 'powershell', false, args.slice(index)) : this.file(word, 'powershell', command);
      }
      const value = args[index + 1];
      switch (option) {
        case 'command': {
          const rest = args.slice(index + 1);
          return rest[0]?.text === '-' ? this.fromStdin('powershell') : rest.length === 0 ? NOTHING : this.script(joinWords(rest, false), 'powershell', false, rest);
        }
        case 'encoded':
          return value === undefined ? NOTHING : this.encoded(value);
        case 'file':
          return value?.text === '-' ? this.fromStdin('powershell') : value === undefined ? NOTHING : this.file(value, 'powershell', command);
        case 'chdir':
          if (value !== undefined) {
            this.chdirs.push(value);
          }
          index += 1;
          break;
        case 'valued':
          index += 1;
          break;
        case 'flag':
          break;
      }
    }
    return this.fromStdin('powershell');
  }

  private encoded(value: ShellWord): Step {
    if (value.dynamic || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.text)) {
      return { kind: 'opaque', reason: 'an encoded PowerShell command cannot be read', gated: false };
    }
    return this.script(staticWord(Buffer.from(value.text, 'base64').toString('utf16le')), 'powershell', false, [value]);
  }

  /** `cmd /c` and `/k` run the rest of the line (`//c` from Git Bash, or attached: `/cgit`); otherwise cmd reads stdin. */
  private cmd(args: readonly ShellWord[]): Step {
    for (let index = 0; index < args.length; index += 1) {
      const word = args[index] ?? staticWord('');
      const run = /^\/\/?[ck](.*)$/is.exec(word.text);
      if (run !== null) {
        const attached = run[1] ?? '';
        const rest = [...(attached === '' ? [] : [{ text: attached, dynamic: word.dynamic }]), ...args.slice(index + 1)];
        return rest.length === 0 ? NOTHING : this.script(joinWords(rest, true), 'cmd', false, [word, ...args.slice(index + 1)]);
      }
      if (!word.text.startsWith('/')) {
        break;
      }
    }
    return this.fromStdin('cmd');
  }

  /** PowerShell's `Start-Process`: the program is `-FilePath` (or the first operand) with its `-ArgumentList` (or the second). */
  private startProcess(args: readonly ShellWord[]): Step {
    let program: ShellWord | undefined;
    const programArgs: ShellWord[] = [];
    let listing = false;
    let waits = false;
    for (let index = 0; index < args.length; index += 1) {
      const word = args[index] ?? staticWord('');
      const parameter = word.dynamic ? undefined : startProcessParameter(word.text);
      waits ||= parameter === 'wait';
      this.otherConfig ||= changesAccount(word.text, args[index + 1]);
      if (parameter === undefined) {
        if (!listing && program === undefined) {
          program = word;
        } else {
          programArgs.push(word);
        }
      } else if (parameter === 'argumentlist') {
        listing = true;
      } else if (parameter === 'filepath') {
        program = args[(index += 1)];
      } else if (parameter === 'workingdirectory') {
        const value = args[(index += 1)];
        if (value !== undefined) {
          this.chdirs.push(value);
        }
      } else if (!START_PROCESS_FLAGS.has(parameter)) {
        index += 1;
      }
    }
    if (program === undefined) {
      return NOTHING;
    }
    this.called = true;
    this.loose ||= !waits;
    // The program splits this text itself, on a space or a tab: a wider split could fake a word such as `--verify`.
    const split = programArgs.flatMap((arg) => (arg.dynamic ? [arg] : arg.text.split(/[ \t]+/).filter((part) => part !== '').map(staticWord)));
    return { kind: 'next', words: [program, ...split] };
  }

  /** cmd's `start`: options start with `/`, `/D` names the folder, and a first operand with spaces (or empty) is the window title. */
  private cmdStart(args: readonly ShellWord[]): Step {
    let index = 0;
    let titled = false;
    let waits = false;
    for (; index < args.length; index += 1) {
      const word = args[index] ?? staticWord('');
      const lower = word.text.toLowerCase();
      waits ||= lower === '/wait';
      if (lower === '/d') {
        const value = args[(index += 1)];
        if (value !== undefined) {
          this.chdirs.push(value);
        }
      } else if (lower.startsWith('/d') && lower.length > 2) {
        this.chdirs.push({ text: word.text.slice(2), dynamic: word.dynamic });
      } else if (CMD_START_VALUED.has(lower)) {
        index += 1;
      } else if (!lower.startsWith('/')) {
        if (titled || (word.text !== '' && !/\s/.test(word.text))) {
          break;
        }
        titled = true;
      }
    }
    this.called = true;
    this.loose ||= !waits;
    return { kind: 'next', words: args.slice(index) };
  }

  /**
   * `teamrig queue`, `teamrig test` and `teamrig pipeline freeze --while` run the words after their first `--` as
   * `commandLine` (test-run/shell.ts) joins them: one word as a command line for the shell `spawn` starts, several as
   * a program and its arguments. What a runner starts is marked `runner`. Any other subcommand is teamrig itself. A
   * subcommand only known when it runs may be a wrapper, so the command is opaque; it keeps its words for the exec
   * guard, as it may be `exec approve`. So is a wrapper whose words before the first literal `--` (all of them when
   * there is none) hold one only known when it runs: it may expand to a `--` of its own, or to several words, so where
   * the command starts is unknown. `args` are the CLI's words, the launcher's own taken off ({@link cliWords}).
   */
  private teamrig(args: readonly ShellWord[], head: ShellWord): Step {
    const [subcommand] = args;
    if (subcommand?.dynamic === true) {
      return { kind: 'opaque', reason: 'the teamrig subcommand it runs is only known when it runs', gated: true, command: this.unread(head, args) };
    }
    const end = args.findIndex((arg) => !arg.dynamic && arg.text === '--');
    const wraps = subcommand !== undefined && TEAMRIG_WRAPPERS.has(subcommand.text);
    if (wraps && (end === -1 ? args : args.slice(0, end)).some((arg) => arg.dynamic)) {
      return { kind: 'opaque', reason: 'where the command teamrig runs starts is only known when it runs', gated: true, command: this.unread(head, args) };
    }
    if (!wraps) {
      return { kind: 'program', program: head, args, env: this.env, chdirs: this.chdirs, stdinArgs: this.stdinArgs, runner: this.runner, runnerArgs: this.runnerArgs, captured: this.captured, otherConfig: this.otherConfig, loose: this.loose };
    }
    const shell = subcommand.text === 'redact-exec' ? redactExecShell(args) : SPAWN_SHELL;
    if (shell === undefined) {
      return { kind: 'opaque', reason: 'the shell redact-exec runs is only known when it runs', gated: true, command: this.unread(head, args) };
    }
    if (subcommand.text === 'redact-exec') {
      const encoded = flagValue(args, '--encoded-command');
      if (encoded !== undefined) {
        const decoded = decodePrompt(encoded.text);
        if (decoded === undefined) {
          return { kind: 'opaque', reason: 'the encoded command redact-exec runs cannot be decoded', gated: true, command: this.unread(head, args) };
        }
        this.runner = true;
        this.runnerArgs = args;
        return this.script({ text: decoded, dynamic: false }, shell, false, [encoded]);
      }
    }
    if (end === -1) {
      return { kind: 'program', program: head, args, env: this.env, chdirs: this.chdirs, stdinArgs: this.stdinArgs, runner: this.runner, runnerArgs: this.runnerArgs, captured: this.captured, otherConfig: this.otherConfig, loose: this.loose };
    }
    const words = args.slice(end + 1);
    const [only] = words;
    if (only === undefined) {
      return NOTHING;
    }
    if (subcommand.text === 'redact-exec' && flagValue(args, '--shell') !== undefined && words.length > 1) {
      return { kind: 'opaque', reason: 'redact-exec with --shell takes the command as one quoted word', gated: true, command: this.unread(head, args) };
    }
    if (TEAMRIG_RUNNERS.has(subcommand.text)) {
      this.runner = true;
      this.runnerArgs = args.slice(0, end);
      this.loose ||= this.runnerArgs.some((arg) => arg.text === '--detach');
    }
    if (words.length === 1) {
      return this.script(only, shell, false, [only]);
    }
    this.called = true;
    return { kind: 'next', words };
  }
}

function flagValue(args: readonly ShellWord[], flag: string): ShellWord | undefined {
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (!arg.dynamic && arg.text === '--') break;
    if (arg.text.startsWith(`${flag}=`)) {
      return { text: arg.text.slice(flag.length + 1), dynamic: arg.dynamic };
    }
    if (arg.dynamic) continue;
    if (arg.text === flag) return args[i + 1];
  }
  return undefined;
}

function redactExecShell(args: readonly ShellWord[]): ShellDialect | undefined {
  const value = flagValue(args, '--shell');
  if (value === undefined) return SPAWN_SHELL;
  if (value.dynamic) return undefined;
  if (value.text === 'powershell') return 'powershell';
  if (value.text === 'cmd') return 'cmd';
  if (value.text === 'bash' || value.text === 'sh') return 'bash';
  return SPAWN_SHELL;
}

/** cmd's `if [/i] [not] exist X command`, `if a==b command`, `if a EQU b command`: the words of the command it runs. */
function cmdIf(words: readonly ShellWord[]): Step {
  let rest = words;
  for (const prefix of ['/i', 'not']) {
    if (rest[0]?.text.toLowerCase() === prefix) {
      rest = rest.slice(1);
    }
  }
  const first = rest[0]?.text ?? '';
  const second = rest[1]?.text ?? '';
  let skip: number;
  if (CMD_IF_TESTS.has(first.toLowerCase())) {
    skip = 2;
  } else if (first.includes('==') && !first.startsWith('==') && !first.endsWith('==')) {
    skip = 1;
  } else if (first.endsWith('==') || (second.startsWith('==') && second !== '==')) {
    skip = 2;
  } else if (CMD_IF_OPERATORS.has(second.toLowerCase())) {
    skip = 3;
  } else {
    return NOTHING;
  }
  return { kind: 'next', words: rest.slice(skip) };
}

type PowerShellOption = 'command' | 'encoded' | 'file' | 'chdir' | 'valued' | 'flag';

/** Classifies a `pwsh` / `powershell` option, which may be abbreviated; undefined for an operand. */
function powerShellOption(text: string): PowerShellOption | undefined {
  const match = /^(?:--?|\/)([A-Za-z][\w-]*)$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const option = (match[1] ?? '').toLowerCase();
  const abbreviates = (name: string, minimum: number): boolean => option.length >= minimum && name.startsWith(option);
  if (option === 'c' || option === 'cwa' || abbreviates('command', 3) || abbreviates('commandwithargs', 8)) {
    return 'command';
  }
  if (option === 'e' || option === 'ec' || abbreviates('encodedcommand', 2)) {
    return 'encoded';
  }
  if (option === 'f' || abbreviates('file', 2)) {
    return 'file';
  }
  if (option === 'wd' || abbreviates('workingdirectory', 2)) {
    return 'chdir';
  }
  if (PS_VALUED_ALIASES.has(option) || PS_VALUED_NAMES.some((name) => abbreviates(name, 3))) {
    return 'valued';
  }
  return 'flag';
}

/** The `Start-Process` parameter a word names, by alias or an unambiguous abbreviation of three or more letters. */
function startProcessParameter(text: string): string | undefined {
  const match = /^-([A-Za-z]+)$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const option = (match[1] ?? '').toLowerCase();
  const found = [...START_PROCESS_PARAMETERS].filter(([name, aliases]) => name === option || aliases.includes(option) || (option.length >= 3 && name.startsWith(option)));
  return found.length === 1 ? found[0]?.[0] : undefined;
}

/** True when a word of `Start-Process` has it start the program as another user: `-Credential`, or `-Verb` with `RunAs` or one not known. */
function changesAccount(text: string, next: ShellWord | undefined): boolean {
  // A colon joins a parameter to its value, as in `-Verb:RunAs`.
  const [, name = '', joined] = /^(-[A-Za-z]+)(?::(.+))?$/.exec(text) ?? [];
  const parameter = startProcessParameter(name);
  const verb = joined ?? (next?.dynamic === true ? '$' : next?.text);
  return parameter === 'credential' || (parameter === 'verb' && verb !== undefined && /^(?:runas|\$)/i.test(verb));
}

/**
 * What one simple command starts, given what it reads on stdin from the line, if anything (see {@link LaunchReader}),
 * what it changes in the environment of what it starts, whatever that is, and the script files the shell itself runs.
 */
export function launch(words: readonly ShellWord[], dialect: ShellDialect, stdin?: ShellWord): Launch & { readonly edits: EnvEdits; readonly shellScripts: readonly ShellWord[] } {
  const reader = new LaunchReader(dialect, stdin);
  const launched = reader.read(words);
  return { ...launched, edits: reader.edits(), shellScripts: reader.shellScripts };
}
