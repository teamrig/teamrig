import { assignmentWord, BASH_SKIPPED, type Assignment } from './launchers.ts';
import { ASSIGNMENT_LIKE, unquotedBindingName } from './setters.ts';
import type { ShellCommand, ShellWord } from './tokenizer.ts';

/**
 * Whether a shell has a search path for `cd` (`CDPATH`, or zsh's `cdpath` array). With one set, `cd sub` may lead to
 * a `sub` in any folder it names. `ignored` is a reader that does not follow it, and never starts to.
 */
export type SearchPath = 'ignored' | 'clear' | 'set';

/** How a command of a parse runs, as far as clearing the search path goes. */
export interface CommandRun {
  /** True when the command surely runs, and in the shell itself: behind no `&&` or `||`, in no pipe and not in the background. */
  readonly sure: boolean;
  /** True when a function's or a `case` branch's body follows it, whose commands may never run. */
  readonly opensBody: boolean;
}

/** A command nothing is known of, so it clears no search path. */
export const UNSURE_RUN: CommandRun = { sure: false, opensBody: false };

/** The search path's two names; zsh ties its array to the variable. */
const SEARCH_NAMES: ReadonlySet<string> = new Set(['CDPATH', 'cdpath']);
/** `${CDPATH:=value}`, which sets it wherever it is expanded. */
const EXPANSION_SETS = /\$\{(?:CDPATH|cdpath):?=/;
/** Keywords whose block's later commands may never run, beside those a program follows (`BASH_SKIPPED`). */
const BLOCK_KEYWORDS: ReadonlySet<string> = new Set(['for', 'select', 'case', 'function']);
/** Builtins that set the variables their arguments assign. */
const DECLARING: ReadonlySet<string> = new Set(['export', 'declare', 'typeset', 'readonly', 'local']);
/** Builtins that set a variable an argument names. */
const NAMING: ReadonlySet<string> = new Set(['read', 'mapfile', 'readarray', 'getopts', 'let', 'wait', 'printf', 'set']);
/** Builtins a POSIX shell keeps the assignments in front of: `CDPATH=/srv :` sets it for the lines after. */
const KEEPING: ReadonlySet<string> = new Set([':', '.', 'source', 'eval', 'export', 'readonly', 'set', 'shift', 'trap', 'unset', 'times']);

/** How the command at `index` of a bash parse runs; see {@link CommandRun}. */
export function commandRun(commands: readonly ShellCommand[], index: number): CommandRun {
  const own = commands[index]?.terminator ?? '';
  const before = commands[index - 1]?.terminator;
  return {
    sure: (before === undefined || (/[;\n]/.test(before) && !/[&|]/.test(before))) && !/(?<![&|])[&|](?![&|])|\|&/.test(own),
    opensBody: own.startsWith('()') || /^\)\n*$/.test(own),
  };
}

/** A bash command without the keywords in front of it, such as `then`, `{`, `time` or `function f {`. */
export interface Unblocked {
  readonly words: readonly ShellWord[];
  /** True when a keyword led it, so it may never run, nor may the commands after it in the same block. */
  readonly inBlock: boolean;
}

/** `command` past its leading keywords. */
export function unblocked(command: readonly ShellWord[]): Unblocked {
  let at = 0;
  for (let word = command[at]; word?.dynamic === false; word = command[at]) {
    if (word.text === 'function') {
      at += 2;
    } else if (BASH_SKIPPED.has(word.text) || word.text === 'time' || (word.text === '-p' && command[at - 1]?.text === 'time')) {
      at += 1;
    } else {
      break;
    }
  }
  return { words: command.slice(at), inBlock: at > 0 || BLOCK_KEYWORDS.has(command[0]?.text ?? '') };
}

/**
 * What an assignment word does to the search path; undefined when it leaves it as it was. Only a `CDPATH` with
 * nothing but empty and `.` entries clears it: `cdpath=(/srv)` reads as an empty `cdpath=` and a command after it.
 */
function assigned(word: ShellWord): 'clear' | 'set' | undefined {
  const [, name = '', operator] = ASSIGNMENT_LIKE.exec(word.text) ?? [];
  if (!SEARCH_NAMES.has(name)) {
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
export function searchPathOf(value: string | undefined): 'clear' | 'set' {
  return (value ?? '').split(':').some((entry) => entry !== '' && entry !== '.') ? 'set' : 'clear';
}

/** What `words` do in turn: a setting one wins, as the order they are read in is not worth a looser answer. */
function together(effects: readonly ('clear' | 'set' | undefined)[]): 'clear' | 'set' | undefined {
  return effects.includes('set') ? 'set' : effects.find((effect) => effect !== undefined);
}

/** Whether an argument names the search path for a builtin to set: `CDPATH`, `CDPATH[0]`, `CDPATH=1` or `-vCDPATH`. */
function namesSearchPath(word: ShellWord): boolean {
  return SEARCH_NAMES.has(/^(?:-[A-Za-z]+?)?(CDPATH|cdpath)(?:$|[[=+])/.exec(word.text)?.[1] ?? '');
}

/** What the assignments in front of a command do to the search path of that command alone. */
export function searchPathFor(assignments: readonly ShellWord[]): 'clear' | 'set' | undefined {
  return together(assignments.map(assigned));
}

/** The search path a shell started with the variables `env` takes from one that has `search`. */
export function searchPathWith(search: SearchPath, env: readonly Assignment[]): SearchPath {
  return search === 'ignored' ? search : (searchPathFor(env.map(assignmentWord)) ?? search);
}

/**
 * What a bash command does to its shell's search path, given the assignments in front of it and its own words
 * past any keyword, `builtin` or `command`; undefined when it leaves it as it was.
 */
export function searchPathAfter(assignments: readonly ShellWord[], words: readonly ShellWord[]): 'clear' | 'set' | undefined {
  if ([...assignments, ...words].some((word) => word.dynamic && EXPANSION_SETS.test(word.text))) {
    return 'set';
  }
  const [program, ...args] = words;
  if (program === undefined) {
    // A quoted `'CDPATH='` is a program's name, which clears nothing.
    return together(assignments.map((word) => (assigned(word) === 'clear' && unquotedBindingName(word) === undefined ? undefined : assigned(word))));
  }
  if (assigned(program) === 'set') {
    // `CDPATH[0]=/srv` sets the variable itself.
    return 'set';
  }
  const name = program.dynamic ? '' : program.text;
  if (KEEPING.has(name) && searchPathFor(assignments) === 'set') {
    return 'set';
  }
  if (DECLARING.has(name)) {
    return together(args.map(assigned));
  }
  if (name === 'for' || name === 'select') {
    return args[0] !== undefined && namesSearchPath(args[0]) ? 'set' : undefined;
  }
  if (NAMING.has(name)) {
    // `printf CDPATH` and `set CDPATH` only print or number the word; with `-v` and `-A` they set it.
    const names = name === 'printf' ? args.some((word) => word.text.startsWith('-v')) : name === 'set' ? args.some((word) => word.text.startsWith('-A')) : true;
    return names && args.some(namesSearchPath) ? 'set' : undefined;
  }
  // `unset -f` removes a function of that name.
  return name === 'unset' && !args.some((word) => word.dynamic || /^-\w*f/.test(word.text)) && args.some((word) => word.text === 'CDPATH') ? 'clear' : undefined;
}

/** Whether bash takes a `cd` target as it is, without the search path: absolute, from home, or from `.` or `..`. */
export function skipsSearchPath(target: string): boolean {
  return /^(?:\/|[A-Za-z]:[\\/]|~(?:\/|$)|\.{1,2}(?:\/|$))/.test(target);
}
