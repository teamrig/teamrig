import { ASSIGNMENT_LIKE } from './setters.ts';
import type { ShellWord } from './tokenizer.ts';

/** Shell variables a reader watches a bash line for, with the forms that set one beside `NAME=value`. */
export interface WatchedVariables {
  readonly names: ReadonlySet<string>;
  /** An argument that names one for a builtin to set: `NAME`, `NAME[0]`, `NAME=1` or `-vNAME`. */
  readonly argument: RegExp;
  /** `${NAME:=value}`, which sets it wherever it is expanded. */
  readonly expansion: RegExp;
}

/** Builtins that set the variables their arguments assign. */
export const DECLARING: ReadonlySet<string> = new Set(['export', 'declare', 'typeset', 'readonly', 'local']);
/** Builtins a POSIX shell keeps the assignments in front of: `NAME=x :` sets it for the lines after. */
export const KEEPING: ReadonlySet<string> = new Set([':', '.', 'source', 'eval', 'export', 'readonly', 'set', 'shift', 'trap', 'unset', 'times']);
/** Builtins that set a variable an argument names. */
const NAMING: ReadonlySet<string> = new Set(['read', 'mapfile', 'readarray', 'getopts', 'let', 'wait', 'printf', 'set']);

/** Watches the variables `names`, each a plain shell name. */
export function watchedVariables(...names: readonly string[]): WatchedVariables {
  const any = names.join('|');
  return {
    names: new Set(names),
    argument: new RegExp(`^(?:-[A-Za-z]+?)?(?:${any})(?:$|[[=+])`),
    expansion: new RegExp(`\\$\\{(?:${any}):?=`),
  };
}

/** The text of a bash command's program; empty when it is only known when the line runs. */
export function programText(words: readonly ShellWord[]): string {
  const [program] = words;
  return program === undefined || program.dynamic ? '' : program.text;
}

/** Whether a word assigns a watched variable, or an element of it. */
function assigns({ names }: WatchedVariables, word: ShellWord): boolean {
  return names.has(ASSIGNMENT_LIKE.exec(word.text)?.[1] ?? '');
}

/**
 * Whether a bash command sets a watched variable in a form that shows no plain value: an expansion, a loop, or a
 * builtin that names it. `words` are the command's own, past the `assignments` in front of it.
 */
export function setsUnseenValue(watched: WatchedVariables, assignments: readonly ShellWord[], words: readonly ShellWord[]): boolean {
  if ([...assignments, ...words].some((word) => word.dynamic && watched.expansion.test(word.text))) {
    return true;
  }
  const [program, ...args] = words;
  if (program !== undefined && assigns(watched, program)) {
    // `NAME[a b]=x` is several words, and still sets the variable itself.
    return true;
  }
  const names = (word: ShellWord): boolean => watched.argument.test(word.text);
  const name = programText(words);
  if (name === 'for' || name === 'select') {
    return args[0] !== undefined && names(args[0]);
  }
  // `printf NAME` and `set NAME` only print or number the word; with `-v` and `-A` they set it.
  const flag = name === 'printf' ? '-v' : name === 'set' ? '-A' : '';
  return NAMING.has(name) && args.some((word) => word.text.startsWith(flag)) && args.some(names);
}

/** Whether a watched variable may hold another value once a bash command has run, `unset` included; see {@link setsUnseenValue}. */
export function maySet(watched: WatchedVariables, assignments: readonly ShellWord[], words: readonly ShellWord[]): boolean {
  if (setsUnseenValue(watched, assignments, words)) {
    return true;
  }
  const name = programText(words);
  const args = words.slice(1);
  const lasting = [...(words.length === 0 || KEEPING.has(name) ? assignments : []), ...(DECLARING.has(name) ? args : [])];
  return lasting.some((word) => assigns(watched, word)) || (name === 'unset' && args.some((word) => watched.names.has(word.text)));
}
