import { assignmentWord, BASH_SKIPPED, type Assignment } from './launchers.ts';
import { ASSIGNMENT_LIKE, unquotedBindingName } from './setters.ts';
import type { ShellCommand, ShellWord } from './tokenizer.ts';
import { DECLARING, KEEPING, programText, setsUnseenValue, watchedVariables } from './watched-variables.ts';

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

/** What a line may have done to the variables a shell's folder commands read, as the shells and programs it starts inherit it. */
export interface FolderVariables {
  readonly search: SearchPath;
  /** True once `HOME` may name another folder than the user's own, so a bare `cd` and `~` lead to one not known. */
  readonly homeMoved: boolean;
}

/** The variable a bare `cd` and `~` read. */
export const HOME_FOLDER = watchedVariables('HOME');
/** The variable `cd -` reads. */
export const PREVIOUS_FOLDER = watchedVariables('OLDPWD');

/** A command nothing is known of, so it clears no search path. */
export const UNSURE_RUN: CommandRun = { sure: false, opensBody: false };

/** The search path's two names; zsh ties its array to the variable. */
const SEARCH_PATH = watchedVariables('CDPATH', 'cdpath');
/** Keywords whose block's later commands may never run, beside those a program follows (`BASH_SKIPPED`). */
const BLOCK_KEYWORDS: ReadonlySet<string> = new Set(['for', 'select', 'case', 'function']);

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
export function searchPathOf(value: string | undefined): 'clear' | 'set' {
  return (value ?? '').split(':').some((entry) => entry !== '' && entry !== '.') ? 'set' : 'clear';
}

/** What `words` do in turn: a setting one wins, as the order they are read in is not worth a looser answer. */
function together(effects: readonly ('clear' | 'set' | undefined)[]): 'clear' | 'set' | undefined {
  return effects.includes('set') ? 'set' : effects.find((effect) => effect !== undefined);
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
export function skipsSearchPath(target: string): boolean {
  return /^(?:\/|[A-Za-z]:[\\/]|~(?:\/|$)|\.{1,2}(?:\/|$))/.test(target);
}
