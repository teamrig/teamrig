import { runsOf, type ProgramRun, type ProgramsContext } from '../package-guard/programs.ts';
import { recordProseWords } from '../push-guard/record-commands.ts';
import { isStaticWord, parseShell, type ShellWord } from '../push-guard/tokenizer.ts';

/** True when the word's text is its value: bash's quotes and expansions read, any other shell's only known part. */
function isPlain(word: ShellWord, run: ProgramRun): boolean {
  return run.dialect === 'bash' ? isStaticWord(word) : !word.dynamic;
}

/**
 * The prose words of a run of a teamrig record command, or undefined when the run is none: the program must be a bare
 * `teamrig` (a PATH lookup, not a file of that name), started by no package runner, with no argument fed from stdin and
 * every word known before it runs, so `"$(git push)"` in a note stays a substitution the line runs.
 */
export function recordProseOf(run: ProgramRun): ReadonlySet<ShellWord> | undefined {
  if (run.program.text !== 'teamrig' || run.packageRunner !== undefined || run.stdinArgs || !run.args.every((word) => isPlain(word, run))) {
    return undefined;
  }
  return recordProseWords(run.args);
}

/**
 * The words a line's guards judge when every program it runs is a teamrig record command (`recordProseOf`), each run's
 * own words with their prose left out; undefined for any other line. Such a line runs no inline code, starts no
 * script or fed shell and sets no environment, so a path, a config name or a push in a note is text it stores (T6785,
 * items 1, 8, 11 and 12 of security's 12-08 refusal triage). Every command the line itself writes must start with the
 * word `teamrig`: a record command a shell, a wrapper or a substitution starts (`bash -c "teamrig add ..."`) is in a
 * line the guards read whole.
 */
export function recordLineWordsOf(line: string, context: ProgramsContext): readonly ShellWord[] | undefined {
  const parse = parseShell(line, context.dialect);
  if (!parse.complete || parse.skipped || !parse.commands.every((command) => command.words[0]?.text === 'teamrig')) {
    return undefined;
  }
  const runs = runsOf(line, context);
  const clean =
    runs.programs.length > 0 &&
    runs.bare.length === 0 &&
    runs.opaque.length === 0 &&
    runs.fedShells.length === 0 &&
    runs.foreignShells.length === 0 &&
    runs.envEdits.length === 0 &&
    runs.files.length === 0 &&
    runs.moves.length === 0;
  if (!clean) {
    return undefined;
  }
  const words: ShellWord[] = [];
  for (const run of runs.programs) {
    const prose = recordProseOf(run);
    if (prose === undefined || run.substitution !== undefined || run.pipe !== undefined || run.piped) {
      return undefined;
    }
    // A target is judged as written, as on a line read whole (`> ~/.teamrig/config.json` keeps its `~`); only one known
    // when the line runs (`> "$OUT"`) sends the line back to be read whole.
    const targets = run.redirections.flatMap((redirection) => (redirection.target === undefined ? [] : [redirection.target]));
    if (targets.some((word) => word.dynamic)) {
      return undefined;
    }
    words.push(run.program, ...run.args.filter((word) => !prose.has(word)), ...targets);
  }
  return words;
}

/**
 * The words a guard judges on a shell line, each text its shell may run (`readings`), when every reading parses whole
 * and runs only teamrig record commands (`recordLineWordsOf`); undefined for any other line, which a guard reads whole.
 */
export function recordWordsOfLine(readings: readonly string[], context: ProgramsContext): readonly ShellWord[] | undefined {
  const words: ShellWord[] = [];
  for (const reading of readings) {
    const read = recordLineWordsOf(reading, context);
    if (read === undefined) {
      return undefined;
    }
    words.push(...read);
  }
  return readings.length > 0 ? words : undefined;
}
