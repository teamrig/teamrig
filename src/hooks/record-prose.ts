import { runsOf, type LineRuns, type ProgramRun, type ProgramsContext } from '../package-guard/programs.ts';
import { isStaticWord, parseShell, type ShellWord } from '../push-guard/tokenizer.ts';

/**
 * The teamrig commands that only write the register or an inbox, each named by the CLI's first one or two words
 * (src/cli/args.ts): what their prose flags hold is stored as text, never opened, run or pushed.
 */
const RECORD_COMMANDS: ReadonlySet<string> = new Set(['add', 'set', 'update', 'approve', 'inbox add']);

/**
 * The flags of a record command whose value is prose: a message, note or proof, a card's texts, a pointer. teamrig
 * takes a flag's value only as the next word, never joined by `=`.
 */
const PROSE_FLAGS: ReadonlySet<string> = new Set([
  ...['--text', '--note', '--proof', '--evidence', '--watch', '--met', '--reason', '--title', '--description'],
  ...['--about', '--ref', '--why', '--question', '--options', '--recommend', '--default', '--why-ask', '--affects'],
]);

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
  const [first, second] = run.args.map((word) => word.text);
  const command = first === 'inbox' ? `${first} ${second ?? ''}` : first;
  if (command === undefined || !RECORD_COMMANDS.has(command)) {
    return undefined;
  }
  const prose = new Set<ShellWord>();
  run.args.forEach((word, index) => {
    const flag = run.args[index - 1];
    if (flag !== undefined && PROSE_FLAGS.has(flag.text) && !prose.has(flag)) {
      prose.add(word);
    }
  });
  return prose;
}

/**
 * The words a line's guards judge when every program it runs is a teamrig record command (`recordProseOf`), each run's
 * own words with their prose left out; undefined for any other line. Such a line runs no inline code, starts no
 * script or fed shell and sets no environment, so a path, a config name or a push in a note is text it stores (T6785,
 * items 1, 8, 11 and 12 of security's 12-08 refusal triage).
 */
export function recordLineWordsOf(runs: LineRuns): readonly ShellWord[] | undefined {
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
    const targets = run.redirections.flatMap((redirection) => (redirection.target === undefined ? [] : [redirection.target]));
    if (!targets.every((word) => isPlain(word, run))) {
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
    const parse = parseShell(reading, context.dialect);
    const read = parse.complete && !parse.skipped ? recordLineWordsOf(runsOf(reading, context)) : undefined;
    if (read === undefined) {
      return undefined;
    }
    words.push(...read);
  }
  return readings.length > 0 ? words : undefined;
}
