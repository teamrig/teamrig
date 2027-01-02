import type { ProgramRun } from '../package-guard/programs.ts';
import { bashNativeWord, resolveDir } from '../push-guard/location.ts';
import { isStaticWord, type ShellWord } from '../push-guard/tokenizer.ts';

/** The git options a run may hold before its subcommand for the secret guard to read where it searches. */
export interface GitOptions {
  /** Each `-C` folder, in the order git applies them. */
  readonly chdirs: readonly ShellWord[];
  /** The index of the subcommand word in the run's arguments. */
  readonly at: number;
}

/** Where a git run's subcommand starts, every `-C` applied, and where that word stands. */
export interface GitStart extends GitOptions {
  readonly dir: string;
}

/** The git options before the subcommand that keep the pager off and start nothing. */
const PLAIN: ReadonlySet<string> = new Set(['--no-pager', '-P']);

/** True when the shell hands the word to git as written: no expansion, and in bash no glob or tilde either. */
function known(word: ShellWord, run: ProgramRun): boolean {
  return run.dialect === 'bash' ? isStaticWord(word) : !word.dynamic;
}

/** True when a folder holds a `..` segment, between either separator. */
function climbs(folder: string): boolean {
  return folder.split(/[\\/]/).includes('..');
}

/**
 * The options before a git run's subcommand, when each is one the guard can follow: `--no-pager`, `-P`, or `-C`
 * with a separate word naming a folder. Undefined for any other option, every abbreviation and joined form
 * (`-Cdir`) included, since git takes a unique prefix of a long option and a deny-list would miss one; for a `-C`
 * value the shell expands or that starts with `~` (PowerShell expands it for a native program, git never does); for
 * an empty one (PowerShell 5.1 drops an empty argument, so git would take the next word as the folder); for one
 * holding a `..` segment, since git's chdir climbs from where a symbolic link leads on Linux and macOS while the
 * guard can only read the path as written (T7730); and for a run with no subcommand.
 */
export function gitOptionsOf(run: ProgramRun): GitOptions | undefined {
  const chdirs: ShellWord[] = [];
  let at = 0;
  for (; at < run.args.length; at += 1) {
    const word = run.args[at];
    if (word === undefined || !word.text.startsWith('-')) {
      break;
    }
    if (PLAIN.has(word.text)) {
      continue;
    }
    const value = run.args[at + 1];
    if (
      word.text !== '-C' ||
      value === undefined ||
      !known(value, run) ||
      value.text === '' ||
      value.text.startsWith('~') ||
      climbs(value.text)
    ) {
      return undefined;
    }
    chdirs.push(value);
    at += 1;
  }
  return at < run.args.length ? { chdirs, at } : undefined;
}

/**
 * Where a git run's subcommand starts (see {@link gitOptionsOf}): its folder, each `-C` resolved from the one before,
 * as git applies them. A Git Bash `/c/x` is `C:/x` there (`bashNativeWord`). Undefined when the run's own folder is
 * only known when it runs, or its options are not ones the guard follows.
 */
export function gitStartOf(run: ProgramRun, home: string): GitStart | undefined {
  const options = gitOptionsOf(run);
  if (options === undefined || run.dir === undefined) {
    return undefined;
  }
  let dir: string | undefined = run.dir;
  for (const chdir of options.chdirs) {
    const target = run.dialect === 'bash' ? bashNativeWord(chdir, home).text : chdir.text;
    dir = resolveDir(dir, target, home);
  }
  return dir === undefined ? undefined : { ...options, dir };
}
