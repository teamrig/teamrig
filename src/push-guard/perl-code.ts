import { inlineCode, interpreterOf } from '../package-guard/inline-code.ts';
import { programName, type ProgramLaunch } from './launchers.ts';
import type { ShellWord } from './tokenizer.ts';

/**
 * What the push guard reads of a perl one-liner's own code (`perl -e`, `-E`, `-ne`, `-pe`). Backticks in a perl
 * string, pattern or comment are text perl never runs, so they are no command; backticks in its code, `qx`,
 * `system`, `exec` and the like run one. The reading is a closed list: it answers 'none' only for code made of the
 * forms it knows, each in a place it knows, none of which runs a command or code it cannot see.
 */

/** 'none': the code runs no command; 'runs': it may run one; 'unknown': the reading cannot tell. */
export type PerlReading = 'none' | 'runs' | 'unknown';

/** A perl call's inline code, the words that hold it, and what the code may run. */
export interface PerlCode {
  readonly code: string;
  /** The arguments perl reads as code: each `-e` value. None for code read on stdin. */
  readonly words: readonly ShellWord[];
  readonly reading: PerlReading;
}

/** Words that run a command, load code from a file or run a string as code. */
const RUNNERS = new Set([
  'system', 'exec', 'qx', 'readpipe', 'open', 'pipe', 'fork', 'syscall', 'eval', 'do', 'require', 'use', 'no', 'dump',
  'goto',
]);
/**
 * The same words anywhere in the code, for code the reading cannot follow. Backticks are left out: the push guard
 * reads those as held text already.
 */
export const PERL_RUNNERS = /\b(?:system|exec|qx|readpipe|open|pipe|fork|syscall|eval|do|require|use|no|dump|goto)\b/;
/**
 * The options whose effect the reading knows: loops and printing (`-n`, `-p`, `-l`, `-a`, `-F,`), record ends, warnings,
 * in-place edits and the code's own. Any other may load code (`-M`, `-d`, `-x`) or take the rest of its word (`-pie`).
 * A record end takes at most three octal digits, read whole, so a long run of digits has one reading, not many.
 */
const OPTION = /^-(?:-|(?:[nplaw]|0[0-7]{0,3}(?![0-7]))*(?:i(?:\.\w+)?|[eE])?|F(?:[,:;]|\\t))$/;

/**
 * The inline code a perl call runs and what it may run, or undefined for any other call and for perl code read
 * from a file. Words after perl's first plain argument or `--` are its arguments, never code, so a reading that
 * takes one as code is 'unknown'; so is a call with an option or variable that loads code from elsewhere.
 */
export function perlCodeOf(launched: ProgramLaunch, stdin: ShellWord | undefined): PerlCode | undefined {
  const interpreter = interpreterOf('perl');
  if (programName(launched.program.text) !== 'perl' || interpreter === undefined) {
    return undefined;
  }
  const { args } = launched;
  const inline = inlineCode({ name: 'perl', args, stdin }, interpreter);
  if (inline === undefined) {
    return undefined;
  }
  const { codeArgs } = inline;
  const words = codeArgs.map((index) => args[index]).filter((word) => word !== undefined);
  // perl runs each `-e` as one line of a single program.
  const code = words.length > 0 ? words.map((word) => word.text).join('\n') : inline.code;
  const options = optionsEnd(args, codeArgs);
  const loads = (word: ShellWord, index: number): boolean => !codeArgs.includes(index) && !OPTION.test(word.text);
  const readable =
    words.every((word) => !word.dynamic) &&
    codeArgs.every((index) => index < options) &&
    !args.slice(0, options).some(loads) &&
    !launched.env.some(({ name }) => name.startsWith('PERL'));
  return { code, words, reading: readable ? readPerl(code) : 'unknown' };
}

/** Where perl's own options end: at its first plain argument, or after `--`. */
function optionsEnd(args: readonly ShellWord[], codeArgs: readonly number[]): number {
  for (const [index, word] of args.entries()) {
    if (codeArgs.includes(index)) {
      continue;
    }
    if (word.text === '--') {
      return index + 1;
    }
    if (!word.text.startsWith('-') || word.text === '-') {
      return index;
    }
  }
  return args.length;
}

/** What perl reads where the reading stands; see {@link PerlReader}. */
type State =
  /** A statement. */
  | 'start'
  /** A term, after an operator, a comma or an open bracket. */
  | 'term'
  /** A function's first argument, or none. */
  | 'function'
  /** The variable of a `my`, `our` or `local`. */
  | 'declared'
  /** An operator, whatever stands next: `/` divides. */
  | 'value'
  /** An operator, or a term to some perls, as a variable may be a file handle: only operators no term starts with. */
  | 'loose';

/** The open brackets: `(`, the `(` of a condition or a loop, a subscript, a block, a block of `map`, `grep` or `sort`. */
type Bracket = 'paren' | 'condition' | 'loop' | '[' | '{' | 'block' | 'list';

/** The functions the reading knows: none runs a command or code from elsewhere. */
const FUNCTIONS = new Set([
  'print', 'printf', 'say', 'push', 'unshift', 'shift', 'pop', 'join', 'sort', 'reverse', 'split', 'grep', 'map', 'keys',
  'values', 'each', 'delete', 'exists', 'defined', 'undef', 'scalar', 'lc', 'uc', 'lcfirst', 'ucfirst', 'length', 'substr',
  'index', 'sprintf', 'chomp', 'chop', 'chr', 'ord', 'abs', 'int', 'die', 'warn', 'exit',
]);
const PRINTERS = new Set(['print', 'printf', 'say']);
const LIST_BLOCKS = new Set(['map', 'grep', 'sort']);
const CONDITIONS = new Set(['if', 'unless', 'while', 'until', 'for', 'foreach']);
const INFIXES = new Set(['and', 'or', 'eq', 'ne', 'lt', 'gt', 'le', 'ge', 'cmp']);
const DECLARES = new Set(['my', 'our', 'local']);
/** Words that take a quoted body: `q{}`, `m//`, `s///`, `tr///`; `qx` is a runner. */
const QUOTE_WORDS = new Set(['q', 'qq', 'qw', 'qr', 'm', 's', 'tr', 'y']);
/** The tokens after which a `/` starts a pattern. */
const PATTERN_AFTER = new Set([
  '', ';', '{', '(', ',', '=~', '!~', '!', '&&', '||', 'and', 'or', 'if', 'unless', 'while', 'split', 'grep', 'map',
]);
/** The tokens after which a quote word takes its body. */
const QUOTE_AFTER = new Set([...PATTERN_AFTER, '}', 'list}', '=', '.', '.=', '=>', 'eq', 'ne', 'join', 'die', 'warn', 'STDERR', 'STDOUT', ...PRINTERS]);
/** The tokens after which `%` starts a hash. */
const HASH_AFTER = new Set(['keys', 'values', 'each', '=', '(', ',', ...DECLARES]);
/** The tokens after which `<STDIN>` reads a line; a handle in a variable (`<$fh>`) is not followed and reads `unknown`. */
const LINE_AFTER = new Set(['(', '=', ',']);
/** Variables perl itself acts on: the files it opens, the handlers and methods it calls. */
const ACTED_ON = /^.(?:ARGV|ARGVOUT|SIG|INC|ISA)$/;

/** What may not follow a name in code: more of it (`::`, the old `'`, a letter perl may take), or a label's colon. */
const NAME_ENDS = String.raw`(?![\w:']|[^ -~\t\n])`;
const WORD = new RegExp(String.raw`[A-Za-z_]\w*${NAME_ENDS}`, 'y');
const SCALAR = new RegExp(String.raw`\$(?:[A-Za-z_]\w*|\d+)${NAME_ENDS}|\$[!@,/&.](?=[ \t\n,;)]|$)`, 'y');
const ARRAY = new RegExp(String.raw`@[A-Za-z_]\w*${NAME_ENDS}`, 'y');
const HASH = new RegExp(String.raw`%[A-Za-z_]\w*${NAME_ENDS}`, 'y');
/** A whole number or a decimal, and the `x3` it runs into (`1x3` is `1 x 3`). */
const NUMBER = /\d+(?:\.\d+)?(?:x\d+)?(?![\w.])|\d+(?=\.\.)/y;
/** Operators no term starts with, so they are operators after any variable. */
const SAFE_OPERATOR = /=>|=~|==|=|!=|!~|>=|>(?!>)|&&=?|\|\|=?|\.=|\.(?![.\d])|[-+]=/y;
/** Operators that only a value before them tells from a term: a pattern, a file, a hash, a sign. */
const VALUE_OPERATOR = /<=>|<=|<(?!<)|\*\*?=?|%=?|[-+]|\.\.(?!\.)|\/(?!\/)=?/y;

/** What may follow a name in a string or pattern: never a subscript, an arrow, more of the name or an escape of one. */
const NAME_ENDS_IN_TEXT = String.raw`(?=$|[ \t\n](?![ \t\n]*(?:[[{]|->))|:(?![:\\])|'(?![\w:\\])|-(?![>\\])|\\[nrt]|[.,;/!?()\]}|"${'`'}=+*&%#~^<>@$])`;
const NAME_IN_TEXT = String.raw`(?:\$(?:[A-Za-z_]\w*|\d+|[!@,/&.])|@[A-Za-z_]\w*)${NAME_ENDS_IN_TEXT}`;
/** The parts of an interpolating string: plain text, an escape with no meaning to the reading, a variable. */
const STRING_TEXT = new RegExp(String.raw`^(?:[^\\$@]|\\(?:[nrtdDsSwWbB1-9]|[^\w\s]|_)|${NAME_IN_TEXT}|\$$|@(?=[ \t\n]|$))*$`);
/** The same for a pattern, where `$` may end a line or a group and `(?{`, `(??{` and `(*{` hold code. */
const PATTERN_TEXT = new RegExp(
  String.raw`^(?:[^\\$@(]|\\(?:[nrtdDsSwWbB1-9]|[^\w\s(]|_|\((?![?*]))|\((?:(?![?*])|\?(?:[:=!]|<[=!]))|${NAME_IN_TEXT}|\$(?=[)|]|$)|@(?=[ \t\n]|$))*$`,
);

/** The delimiters a quoted body may have, with the close of each. */
const CLOSERS: Readonly<Record<string, string>> = { '/': '/', '|': '|', '!': '!', '{': '}', '(': ')', '[': ']' };

/** Reads perl code token by token; see {@link PerlCode}. */
export function readPerl(code: string): PerlReading {
  return new PerlReader(code).read();
}

/**
 * Reads the few forms of perl that everyday one-liners use: a token it does not know, or one where it does not expect
 * it, ends the reading as 'unknown'. So perl code the reading has no rule for costs a question, never a missed command.
 */
class PerlReader {
  private readonly code: string;
  private index = 0;
  private state: State = 'start';
  /** The last token, where what follows it depends on it. */
  private last = '';
  /** Whether a blank stands before this token. */
  private spaced = false;
  /**
   * What stands right before this token, for what may follow it directly: a subscript only after a variable, `++` or
   * `--` after a variable or its one subscript. A subscript after a subscript, like an arrow, may take a name from a
   * string and reach a variable no token names (`$h{a}[0]` with `$h{a} = "ARGV"`), so the reading has no rule for it.
   */
  private after: '' | 'variable' | 'subscript' = '';
  private readonly open: Bracket[] = [];
  private stop: PerlReading = 'unknown';

  constructor(code: string) {
    this.code = code;
  }

  read(): PerlReading {
    for (;;) {
      this.spaced = this.take(/[ \t\n]+/y) !== undefined;
      const char = this.code[this.index];
      if (char === undefined) {
        return this.open.length === 0 ? 'none' : 'unknown';
      }
      const follows = this.spaced ? '' : this.after;
      this.after = '';
      if (!this.token(char, follows)) {
        return this.stop;
      }
    }
  }

  /** Reads one token; false where the reading ends. */
  private token(char: string, follows: PerlReader['after']): boolean {
    if (char === '=' && (this.index === 0 || this.code[this.index - 1] === '\n')) {
      // A POD block: perl skips it up to `=cut`.
      return false;
    }
    if (/[A-Za-z_]/.test(char)) {
      return this.word();
    }
    if (/\d/.test(char)) {
      return this.operand() && this.take(NUMBER) !== undefined && this.becomes('value', 'number');
    }
    switch (char) {
      case '`':
        this.stop = 'runs';
        return false;
      case '#':
        return this.state === 'start' && this.take(/#[^\n]*/y) !== undefined;
      case "'":
      case '"':
        return this.string(char);
      case '$':
        return this.scalar();
      case '@':
        return this.operand() && this.variable(ARRAY) && this.becomes('loose', '@');
      case '{':
      case '[':
        return this.opens(char, follows === 'variable');
      case '(':
        return this.paren();
      case '}':
      case ']':
      case ')':
        return this.closes(char);
      case ';':
        return this.statementEnd();
      default:
        return this.operator(char, follows !== '');
    }
  }

  private take(pattern: RegExp): string | undefined {
    pattern.lastIndex = this.index;
    const text = pattern.exec(this.code)?.[0];
    this.index += text?.length ?? 0;
    return text;
  }

  private becomes(state: State, last: string): true {
    this.state = state;
    this.last = last;
    return true;
  }

  private begins(bracket: Bracket, state: State, last: string): true {
    this.open.push(bracket);
    return this.becomes(state, last);
  }

  /** Whether a term may stand here. */
  private operand(): boolean {
    return this.state === 'start' || this.state === 'term' || this.state === 'function';
  }

  /** Whether a term just ended, so an operator may follow. */
  private ended(): boolean {
    return this.state === 'value' || this.state === 'loose';
  }

  /** A variable's name; false for one perl acts on, which may open a file or run a name as code. */
  private variable(pattern: RegExp): boolean {
    const name = this.take(pattern);
    if (name !== undefined && ACTED_ON.test(name)) {
      this.stop = 'runs';
      return false;
    }
    return name !== undefined;
  }

  private scalar(): boolean {
    if ((!this.operand() && this.state !== 'declared') || !this.variable(SCALAR)) {
      return false;
    }
    this.after = /\w/.test(this.code[this.index - 1] ?? '') ? 'variable' : '';
    // A variable right after a function may be its file handle, so a term may follow it: `print $fh /x/`.
    return this.becomes(this.state === 'function' || this.state === 'declared' ? 'loose' : 'value', '$');
  }

  private string(delimiter: string): boolean {
    const body = this.operand() ? this.body(delimiter, delimiter) : undefined;
    return body !== undefined && (delimiter === "'" || STRING_TEXT.test(body)) && this.becomes('value', 'string');
  }

  /** A `{` or `[`: a subscript right after a variable, or the block of a condition or of `map`, `grep` or `sort`. */
  private opens(char: '{' | '[', subscript: boolean): boolean {
    if (subscript) {
      if (this.take(/\{[A-Za-z_]\w*\}/y) !== undefined) {
        this.after = 'subscript';
        return this.becomes('loose', 'subscript');
      }
      this.index += 1;
      return this.begins(char, 'term', 'subscript');
    }
    const list = this.state === 'function' && LIST_BLOCKS.has(this.last);
    if (char === '[' || (!list && this.last !== 'condition)')) {
      return false;
    }
    this.index += 1;
    return this.begins(list ? 'list' : 'block', 'start', '{');
  }

  private paren(): boolean {
    if (this.ended()) {
      return false;
    }
    this.index += 1;
    const condition = this.state === 'term' && CONDITIONS.has(this.last);
    const loop = condition && this.last.startsWith('for');
    // A function's parentheses change nothing of what its first argument may be: `print($fh /x/)`.
    const state = this.state === 'function' ? 'function' : 'term';
    return this.begins(loop ? 'loop' : condition ? 'condition' : 'paren', state, '(');
  }

  private closes(char: '}' | ']' | ')'): boolean {
    const bracket = this.open.pop();
    if (bracket === undefined || this.state === 'declared') {
      return false;
    }
    this.index += 1;
    switch (bracket) {
      case 'paren':
        return char === ')' && this.becomes('value', ')');
      case 'condition':
      case 'loop':
        return char === ')' && this.becomes('value', 'condition)');
      case '[':
      case '{':
        this.after = 'subscript';
        return char === CLOSERS[bracket] && this.ended() && this.becomes('loose', 'subscript');
      case 'block':
        return char === '}' && this.becomes('start', '}');
      case 'list':
        return char === '}' && this.becomes('function', 'list}');
    }
  }

  private statementEnd(): boolean {
    const bracket = this.open.at(-1);
    if (this.state === 'declared' || !(bracket === undefined || bracket === 'block' || bracket === 'list' || bracket === 'loop')) {
      return false;
    }
    this.index += 1;
    return this.becomes('start', ';');
  }

  private operator(char: string, incremented: boolean): boolean {
    if (char === '-' && this.code[this.index + 1] === '>') {
      // An arrow may take a name from a string: `$x->[0]` with `$x = "ARGV"` writes @ARGV.
      return false;
    }
    const doubled = this.take(/\+\+|--/y);
    if (doubled !== undefined) {
      if (this.ended()) {
        // After a variable it ends it, and leaves what may follow as it was.
        return incremented && this.becomes(this.state, doubled);
      }
      return this.state !== 'function' && this.operand() && this.code[this.index] === '$' && this.becomes('term', doubled);
    }
    if (this.ended()) {
      const operator = this.take(SAFE_OPERATOR) ?? (this.state === 'value' ? this.take(VALUE_OPERATOR) : undefined) ?? this.take(/,/y);
      return operator !== undefined && this.becomes('term', operator);
    }
    if (char === '/') {
      return this.pattern();
    }
    if (char === ',') {
      return this.state === 'function' && this.take(/,/y) !== undefined && this.becomes('term', ',');
    }
    if (char === '%') {
      return HASH_AFTER.has(this.last) && this.variable(HASH) && this.becomes('loose', '%');
    }
    if (char === '<') {
      // Only <STDIN> is followed: a handle in a variable may hold a string such as "ARGV", whose magic open runs an
      // argument like "cmd |", so <$x> reads unknown.
      return LINE_AFTER.has(this.last) && this.take(/<STDIN>/y) !== undefined && this.becomes('value', '<>');
    }
    if (char === '!') {
      return this.operand() && this.take(/!(?![=~])/y) !== undefined && this.becomes('term', '!');
    }
    return (this.state === 'term' || this.last === '(') && this.take(/-(?=[\d$])/y) !== undefined && this.becomes('term', '-');
  }

  private word(): boolean {
    if (this.state === 'start' && this.take(/for(?:each)?[ \t]+(?:my[ \t]+)?\$[A-Za-z_]\w*[ \t]*\(/y) !== undefined) {
      return this.begins('loop', 'term', '(');
    }
    const word = this.take(WORD);
    if (word === undefined) {
      return false;
    }
    if (RUNNERS.has(word) || word === 'ARGV') {
      this.stop = 'runs';
      return false;
    }
    const { state, last } = this;
    if (/^[ \t]*=>/.test(this.code.slice(this.index))) {
      return (last === '(' || last === ',') && this.operand() && this.becomes('value', 'string');
    }
    if (QUOTE_WORDS.has(word)) {
      return this.operand() && QUOTE_AFTER.has(last) && this.quoteWord(word);
    }
    if (FUNCTIONS.has(word)) {
      return this.operand() && this.becomes('function', word);
    }
    if (CONDITIONS.has(word) || (word === 'elsif' && state === 'start' && last === '}')) {
      return state !== 'term' && state !== 'declared' && this.becomes('term', word === 'elsif' ? 'if' : word);
    }
    if (INFIXES.has(word)) {
      const follows = this.ended() || (state === 'function' && (word === 'and' || word === 'or'));
      return follows && this.becomes('term', word);
    }
    if (word === 'x') {
      return this.ended() && /^[ \t]/.test(this.code.slice(this.index)) && this.becomes('term', word);
    }
    if (DECLARES.has(word)) {
      return this.operand() && this.becomes('declared', word);
    }
    if (word === 'next' || word === 'last') {
      return this.operand() && this.becomes('loose', word);
    }
    if (word === 'STDERR' || word === 'STDOUT') {
      return state === 'function' && PRINTERS.has(last) && this.becomes('function', word);
    }
    const block = (word === 'else' && last === '}') || word === 'BEGIN' || word === 'END';
    return block && state === 'start' && this.take(/[ \t\n]*\{/y) !== undefined && this.begins('block', 'start', '{');
  }

  /** The body of `q`, `qq`, `qw`, `qr`, `m`, `s`, `tr` or `y`, right after the word, and its flags. */
  private quoteWord(word: string): boolean {
    const open = this.code[this.index] ?? '';
    const close = CLOSERS[open];
    const body = close === undefined ? undefined : this.body(open, close);
    if (close === undefined || body === undefined) {
      return false;
    }
    let second = '';
    if (word === 's' || word === 'tr' || word === 'y') {
      // The second part shares the first's delimiter: step back onto it, or read the next pair.
      this.index -= open === close ? 1 : 0;
      const found = this.code[this.index] === open ? this.body(open, close) : undefined;
      if (found === undefined) {
        return false;
      }
      second = found;
    }
    switch (word) {
      case 'm':
      case 'qr':
        return PATTERN_TEXT.test(body) && this.flags(/[gims]*(?!\w)/y);
      case 's':
        // With `/e` the second part is code.
        return PATTERN_TEXT.test(body) && STRING_TEXT.test(second) && this.flags(/[gimsr]*(?!\w)/y);
      case 'tr':
      case 'y':
        return this.flags(/[cdsr]*(?!\w)/y);
      default:
        return (word !== 'qq' || STRING_TEXT.test(body)) && this.flags(/(?!\w)/y);
    }
  }

  private pattern(): boolean {
    const body = this.operand() && PATTERN_AFTER.has(this.last) ? this.body('/', '/') : undefined;
    return body !== undefined && PATTERN_TEXT.test(body) && this.flags(/[gims]*(?!\w)/y);
  }

  /** The flags after a quoted body; false for any others, which perls read differently. */
  private flags(allowed: RegExp): boolean {
    return this.take(allowed) !== undefined && this.becomes('value', 'quote');
  }

  /**
   * The text between the delimiter at the reading's place and its close, which a backslash escapes; bracket
   * delimiters nest. Leaves the place after the close. Undefined when it never closes.
   */
  private body(open: string, close: string): string | undefined {
    const { code } = this;
    let depth = 0;
    for (let index = this.index + 1; index < code.length; index += 1) {
      const char = code[index];
      if (char === '\\') {
        index += 1;
      } else if (char === close && depth === 0) {
        const body = code.slice(this.index + 1, index);
        this.index = index + 1;
        return body;
      } else if (close !== open && char === open) {
        depth += 1;
      } else if (close !== open && char === close) {
        depth -= 1;
      }
    }
    return undefined;
  }
}
