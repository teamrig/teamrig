import { BASH_SKIPPED } from '../push-guard/launchers.ts';
import type { ShellCommand, ShellDialect } from '../push-guard/tokenizer.ts';

/**
 * Which commands of a script may run later than they stand, so that a command written after one may run before it: one
 * in a loop, whose next round follows the whole body, in a function's body, in a coprocess, or in a list the shell runs
 * in the background. A `trap` handler is read as a script of its own, which the launcher marks.
 */

/** A `&` that ends a list, not one that is part of `&&`, `|&`, `;&` or `;;&`. */
const BACKGROUND = /(?:^|[^&|;])&(?!&)/;
/** The words that open a loop. */
const LOOPS: Readonly<Record<ShellDialect, ReadonlySet<string>>> = {
  bash: new Set(['for', 'while', 'until', 'select']),
  powershell: new Set(['for', 'foreach', 'while', 'until', 'do', 'switch']),
  cmd: new Set(['for']),
};
/** PowerShell's commands that run a block of their own words once per value piped to them. */
const PIPED_LOOPS: ReadonlySet<string> = new Set(['foreach-object', 'foreach', '%', 'where-object', 'where', '?']);
/** PowerShell's commands that return before a block of their own words has run, or that run it on each event. */
const JOBS: ReadonlySet<string> = new Set(['start-job', 'sajb', 'start-threadjob', 'register-objectevent', 'register-engineevent']);
/** A `|` that pipes on to the next command, not one that is part of `||`. */
const PIPES_ON = /(?:^|[^|])\|(?!\|)/;
/**
 * What a word holds whose commands run beside the command it is a word of, or whenever that one runs them: a process
 * substitution in bash, a block in PowerShell, but not a table (`@{ }`) or a variable (`${ }`).
 */
const HELD: Readonly<Record<ShellDialect, RegExp | undefined>> = { bash: /[<>]\(/, powershell: /(?<![@$])\{/, cmd: undefined };
/** The words that open a block the shell runs later, or on an event. */
const DEFERRED: Readonly<Record<ShellDialect, ReadonlySet<string>>> = {
  bash: new Set(['function', 'coproc']),
  powershell: new Set(['function', 'filter', 'workflow', 'trap']),
  cmd: new Set(),
};

/**
 * True per command that may run later than it stands. It keeps no track of how blocks nest, so it may mark more: all up
 * to the last background list, and all from a block's start to the last word that can close one, or to the end when
 * none follows.
 */
export function lateCommands(commands: readonly ShellCommand[], dialect: ShellDialect): readonly boolean[] {
  const lastBrace = commands.findLastIndex((command) => command.terminator.includes('}') || command.words.some((word) => word.text === '}'));
  const lastBracket = commands.findLastIndex((command) => command.terminator.includes(')'));
  const lastDone = commands.findLastIndex((command) => command.words[0]?.text === 'done');
  const lastPiped = dialect === 'powershell' ? pipelineEnds(commands) : [];
  const end = commands.length - 1;
  /** The last command of the block `command` opens, or undefined when it opens none. */
  const endOf = (command: ShellCommand, index: number): number | undefined => {
    const closedAt = (...closers: readonly number[]): number => closers.find((closer) => closer >= index) ?? end;
    if (dialect === 'powershell' && opens(command, PIPED_LOOPS, dialect) && command.words.some((word) => word.text.startsWith('{'))) {
      // Each value goes down the whole pipeline before the next one, so the blocks behind this one take turns with it.
      return lastPiped[index];
    }
    if (dialect === 'powershell' && opens(command, JOBS, dialect)) {
      return index;
    }
    if (dialect === 'powershell' && command.terminator.startsWith('{') && command.words.at(-1)?.text.endsWith('=') === true) {
      // An assignment keeps the block, for a later command to run.
      return closedAt(lastBrace);
    }
    if (opens(command, LOOPS[dialect], dialect)) {
      // The `do` of cmd's `for` takes the rest of its line. PowerShell's `do { } while ( )` ends at a bracket.
      return dialect === 'bash' ? closedAt(lastDone) : dialect === 'cmd' ? end : closedAt(lastBrace, lastBracket);
    }
    // `name()` ends at its brackets.
    if (opens(command, DEFERRED[dialect], dialect) || (dialect === 'bash' && command.terminator.startsWith('()'))) {
      const braced = dialect === 'powershell' || command.words[2]?.text === '{' || commands[index + 1]?.words[0]?.text === '{';
      return braced ? closedAt(lastBrace) : end;
    }
    return undefined;
  };
  // cmd's `&` runs one command after the other.
  let until = dialect === 'cmd' ? -1 : commands.findLastIndex((command) => BACKGROUND.test(command.terminator));
  const late: boolean[] = [];
  for (const [index, command] of commands.entries()) {
    const last = endOf(command, index);
    if (last !== undefined) {
      until = Math.max(until, last);
    }
    const holds = (commands[index - 1]?.nesting ?? 0) > command.nesting;
    if (holds && (last !== undefined || holdsLate(command, HELD[dialect]))) {
      // What stands inside the command that opens the block is read before it: `while x=$(a)`, `ForEach-Object { a }`.
      for (let inner = index - 1; (commands[inner]?.nesting ?? 0) > command.nesting; inner -= 1) {
        late[inner] = true;
      }
    }
    late.push(index <= until);
  }
  return late;
}

/** True when a word or a redirection of `command` holds what `held` matches. */
function holdsLate({ words, redirections }: ShellCommand, held: RegExp | undefined): boolean {
  return held !== undefined && (words.some((word) => held.test(word.text)) || redirections.some(({ target }) => target !== undefined && held.test(target.text)));
}

/** Per command, the last one of the pipeline it stands in, found from the end so a long pipeline is walked once. */
function pipelineEnds(commands: readonly ShellCommand[]): readonly number[] {
  const ends: number[] = [];
  const next = new Map<number, number>();
  for (const [back, { nesting, terminator }] of [...commands].reverse().entries()) {
    const index = commands.length - 1 - back;
    const last = (PIPES_ON.test(terminator) ? next.get(nesting) : undefined) ?? index;
    next.set(nesting, last);
    ends[index] = last;
  }
  return ends;
}

/** True when `command` starts with one of `words`, past the keywords that may stand before it, or a PowerShell assignment. */
function opens({ words }: ShellCommand, openers: ReadonlySet<string>, dialect: ShellDialect): boolean {
  const isOpener = (text: string): boolean => openers.has(dialect === 'bash' ? text : text.toLowerCase());
  if (dialect === 'cmd') {
    // `if exist x for ...`: any `for` counts.
    return words.some((word) => isOpener(word.text));
  }
  const command = dialect === 'powershell' && words[1]?.text === '=' ? words.slice(2) : words;
  const head = command.find((word) => isOpener(word.text) || !(BASH_SKIPPED.has(word.text) || word.text === 'time'));
  return head !== undefined && isOpener(head.text);
}
