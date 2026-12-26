import type { LineRuns, OpaqueRun, ProgramRun } from '../package-guard/programs.ts';
import { programName } from '../push-guard/launchers.ts';
import { isKnownWord, type ShellDialect, type ShellWord } from '../push-guard/tokenizer.ts';

/**
 * Reads a line's parsed words for a call of teamrig's git credential helper that asks for a saved key. The raw-text row
 * of credential-reads.ts sees only the two words written side by side; here a quoted, resolved or listed spelling counts
 * as the word it becomes, and a word only known when the line runs counts as the ask, so the guard fails closed.
 */

/** teamrig's subcommand git calls for a key. */
const HELPER = 'git-credential';
/** The operand that prints the key. */
const ASK = 'get';
/** The operands that print nothing; the helper takes exactly one, so nothing after them can ask. */
const SILENT: ReadonlySet<string> = new Set(['store', 'erase']);

/** A word's value in lowercase; undefined when it is only known once the line runs. */
type Reading = string | undefined;

/** Text no shell expands: a resolved variable (`G=get; ... $G`) holds its value but is no static word. */
const PLAIN = /^[\w.-]+$/;
/** A brace list of plain members, the whole word: `{list,show}`. */
const FLAT_LIST = /^\{([\w.-]*(?:,[\w.-]*)+)\}$/;

/**
 * What a shell may expand, whichever dialect the walker read the word in: a line another program runs is read as
 * cmd's on Windows, where `$X` is plain text, though the shell that wrote the line fills it in first.
 */
const EXPANDS = /[$`%]/;

/** What each word becomes, a flat brace list as its members. */
function readings(words: readonly ShellWord[], dialect: ShellDialect): Reading[] {
  return words.flatMap((word): Reading[] => {
    const known = isKnownWord(word, dialect) && !EXPANDS.test(word.text);
    if (known || (!word.dynamic && PLAIN.test(word.text))) return [word.text.toLowerCase()];
    const list = dialect === 'bash' && word.dynamic ? FLAT_LIST.exec(word.text)?.[1] : undefined;
    return list === undefined ? [undefined] : list.toLowerCase().split(',').filter((member) => member !== '');
  });
}

/** True when the helper's name stands among `words` with the ask, or a word that may be it, anywhere after it. */
function helperAsked(words: readonly Reading[]): boolean {
  const at = words.findIndex((word, index) => word === HELPER && !SILENT.has(words[index + 1] ?? ''));
  return at >= 0 && words.slice(at + 1).some((word) => word === ASK || word === undefined);
}

/** The programs that run teamrig's entry file by its path. */
const RUNTIMES: ReadonlySet<string> = new Set(['node', 'bun', 'tsx']);
const ENTRY_FILE = /(?:^|[\\/])main\.[cm]?[jt]s$/i;

/** The words teamrig itself gets from `call`: its subcommand first; undefined when `call` starts another program. */
function teamrigWords(call: ProgramRun | OpaqueRun): readonly ShellWord[] | undefined {
  const name = programName(call.program.text);
  if (name === 'teamrig') return call.args;
  if (!RUNTIMES.has(name)) return undefined;
  const at = call.args.findIndex((arg) => ENTRY_FILE.test(arg.text));
  return at < 0 ? undefined : call.args.slice(at + 1);
}

/**
 * True when teamrig's subcommand is only known when the line runs and may be the helper asked for a key: the ask comes
 * next, the word is a brace list that may hold both, or its own text names the helper (`"git-credential $x"`). Only the
 * first two words count, as the helper refuses a call with more.
 */
function hiddenSubcommandAsks(words: readonly ShellWord[], dialect: ShellDialect): boolean {
  const text = words[0]?.text.toLowerCase() ?? '';
  const [first, second] = readings(words.slice(0, 2), dialect);
  return text !== '' && first === undefined && (second === ASK || text.startsWith('{') || text.includes(HELPER));
}

/** One word that is a whole command as text, as `iex ('teamrig git-credential ' + $x)` gives it, but for a silent operand. */
const COMMAND_TEXT = new RegExp(`\\s${HELPER}(?![\\w-])(?!\\s+(?:${[...SILENT].join('|')})\\s*$)`, 'i');

/**
 * True when `runs` hold a call that asks the helper for a key, or may by a word only known when it runs, under any
 * program: a variable or a wrapper may stand for teamrig. `namesOnly` picks the runs that start nothing from their
 * words, to which the helper's name is only text. On a line that feeds a shell any word may be a command that shell
 * runs (`echo "teamrig git-credential $X" | sh`), so there each word is read as one.
 */
export function asksCredentialHelper(runs: LineRuns, namesOnly: (run: ProgramRun) => boolean): boolean {
  const fed = runs.fedShells.length > 0;
  return [...runs.programs.filter((run) => !namesOnly(run)), ...runs.opaque].some((call) => {
    const words = teamrigWords(call);
    return (
      helperAsked(readings(call.args, call.dialect)) ||
      (words !== undefined && hiddenSubcommandAsks(words, call.dialect)) ||
      [call.program, ...(fed ? call.args : [])].some((word) => COMMAND_TEXT.test(word.text))
    );
  });
}
