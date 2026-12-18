import type { ShellWord } from './tokenizer.ts';

/**
 * The entry points GNU parallel's package installs that run a command they are handed, in their arguments (after
 * `:::` too) or on stdin: `parallel`, `sem` (`parallel --semaphore`), `env_parallel`, the shell functions `parset`
 * and `env_parset`, and `niceload`, which runs its command under a load limit. One table read by the argument and
 * the stdin paths of the push guard alike, so an entry point cannot be read by one and missed by the other (T7330).
 */
const ENTRY_POINTS: ReadonlySet<string> = new Set(['parallel', 'sem', 'env_parallel', 'parset', 'env_parset', 'niceload']);
/** env_parallel's script for one shell: `env_parallel.bash`, `env_parallel.zsh`, `env_parallel.fish`, ... */
const PER_SHELL_ENTRY = /^env_parallel\.[a-z]+$/;
/** The shell functions that evaluate their first word, the names of the variables they set, as shell code. */
const NAME_SETTERS: ReadonlySet<string> = new Set(['parset', 'env_parset']);

/** True when `name`, a program name as `programName` gives it, is one of GNU parallel's entry points. */
export function isGnuParallel(name: string): boolean {
  return ENTRY_POINTS.has(name) || PER_SHELL_ENTRY.test(name);
}

/**
 * The word `parset` or `env_parset` evaluates as shell code to set its variables (`parset a,b cmd ::: x`): its
 * first argument, whatever it holds, as both functions take it. Undefined for any other program, or when there is
 * no such word.
 */
export function evaluatedNames(name: string, args: readonly ShellWord[]): ShellWord | undefined {
  return NAME_SETTERS.has(name) ? args[0] : undefined;
}
