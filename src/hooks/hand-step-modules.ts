// What a hand step file Node runs loads (T5149, issue #2201), read for `teamrig audit --file` under tr-security's
// T6909 verdict: C1, every module specifier is a string literal that starts with `node:`; C2, an import or require
// whose argument is not one such literal alone is refused, read by a tokenizer that tells code from strings and
// comments, never by a regex over the source; C3, a call that can run code outside the pin (a child process, vm,
// createRequire, eval) is reported for the reviewer to clear, not refused. The reviewer's read of the whole file stays
// the control, as for a .ps1 or .sh step; this check closes the paths that load code the reader does not see.
//
// The tokenizer reads only what it can read the way Node does, and refuses the rest rather than guess (T7220 verdict):
// it reads no regular expression literal, since only a parser tells one from a division (a `/` that does not follow a
// value is refused, and the step writes `new RegExp('...')`); it reads ASCII only, with LF or CRLF line ends, since Node
// also ends a comment at a lone CR, U+2028 or U+2029; and it refuses the HTML-like comment markers `<!--` and `-->`,
// which CommonJS reads as comments, and `--!>`, which HTML does. A later edit that reads any of these instead brings back
// the desync it closes.

/** One token of a Node step's code, with the line it starts on. */
type Token =
  | { readonly kind: 'name'; readonly text: string; readonly line: number }
  | { readonly kind: 'punct'; readonly text: string; readonly line: number }
  | { readonly kind: 'string'; readonly value: string; readonly line: number }
  | { readonly kind: 'template'; readonly line: number }
  | { readonly kind: 'number'; readonly line: number };

/** Where and why a file could not be read apart into code, strings and comments. */
interface Unreadable {
  readonly line: number;
  readonly why: string;
}

/** The tokens of a file, or why it could not be read apart into code, strings and comments. */
type Lexed = { readonly ok: true; readonly tokens: readonly Token[] } | ({ readonly ok: false } & Unreadable);

/** The keywords whose `( ... )` header a statement follows, so a `/` after its `)` may start a regular expression. */
const HEADER_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

/**
 * The reserved and contextual words after which a `/` may start a regular expression: none ends a value. `this`,
 * `super`, `null`, `true` and `false` do, so they are not here. A word that is a plain name in some file (`of`,
 * `await`, `let`) is here too: reading it as a name could be wrong, and a wrong reading is what this reader refuses.
 */
const NOT_VALUE_WORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do',
  'else', 'enum', 'export', 'extends', 'finally', 'for', 'function', 'if', 'implements', 'import', 'in', 'instanceof',
  'interface', 'let', 'new', 'of', 'package', 'private', 'protected', 'public', 'return', 'static', 'switch', 'throw',
  'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
]);

/**
 * The punctuators read longest first, so `?.`, `=>`, `++` and `--` are one token. A `/` after `++` or `--` is
 * refused: a postfix one ends a value, a prefix one does not, and only a parser tells which.
 */
const PUNCTUATORS = ['...', '?.', '=>', '++', '--', '(', ')', '[', ']', '{', '}', '.', ',', ';', ':', '?'];

/**
 * The HTML-like comment markers: CommonJS reads `<!--` anywhere and `-->` at a line start as a line comment. HTML also
 * ends a comment at `--!>`, which is never valid JavaScript, so refusing it too costs no working step (T8134).
 */
const HTML_COMMENT_MARK = /<!--|--+!?>/y;

/** The byte order mark a Windows editor may write first, which Node drops before it reads the file. */
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const NAME_START = /[A-Za-z_$#]/u;
const NAME_PART = /[\w$]/u;

/**
 * The first character Node would read differently from this reader: one outside ASCII (a line or paragraph
 * separator ends a comment in Node, and a lookalike letter misleads the reviewer), or a CR with no LF after it, which
 * Node takes for a line end.
 */
function unreadableCharacter(text: string): Unreadable | undefined {
  let line = 1;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code === 10) {
      line += 1;
    } else if (code === 13 && text.charCodeAt(at + 1) !== 10) {
      return { line, why: 'a carriage return with no line feed after it' };
    } else if (code > 0x7f) {
      const point = (text.codePointAt(at) ?? code).toString(16).toUpperCase().padStart(4, '0');
      return { line, why: `a character outside ASCII (U+${point}); a Node step is written in ASCII only` };
    }
  }
  return undefined;
}

/** A reader over one file's text: its position, line and the tokens read so far. */
class Lexer {
  private at = 0;
  private line = 1;
  private readonly tokens: Token[] = [];
  /** Per open `{` or template `${`: whether its `}` goes back into a template's text. */
  private readonly braces: boolean[] = [];
  /** Per open `(`: whether it opens an `if`, `while`, `for` or `with` header. */
  private readonly parens: boolean[] = [];
  /** The `)` tokens that close such a header, after which a statement (and so a regular expression) may start. */  private readonly headerCloses = new WeakSet<Token>();
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  /** The file's tokens, or where and why it could not be read. */
  read(): Lexed {
    const unreadable = unreadableCharacter(this.text);
    if (unreadable !== undefined) {
      return { ok: false, ...unreadable };
    }
    if (this.text.startsWith('#!')) {
      this.skipLine();
    }
    while (this.at < this.text.length) {
      const problem = this.step();
      if (problem !== undefined) {
        return { ok: false, line: this.line, why: problem };
      }
    }
    if (this.braces.includes(true)) {
      return { ok: false, line: this.line, why: 'a template literal is not closed' };
    }
    return { ok: true, tokens: this.tokens };
  }

  /** Reads one token, space or comment; the problem when the text cannot be read as code. */
  private step(): string | undefined {
    const char = this.text[this.at] ?? '';
    const next = this.text[this.at + 1] ?? '';
    if (char === '\n') {
      this.line += 1;
      this.at += 1;
      return undefined;
    }
    if (/\s/u.test(char)) {
      this.at += 1;
      return undefined;
    }
    if (char === '/' && next === '/') {
      this.skipLine();
      return undefined;
    }
    if (char === '/' && next === '*') {
      return this.skipBlockComment();
    }
    if (char === "'" || char === '"') {
      return this.readString(char);
    }
    if (char === '`') {
      this.tokens.push({ kind: 'template', line: this.line });
      this.at += 1;
      return this.readTemplateText();
    }
    if (char === '/' && !this.previousEndsValue()) {
      return "a / that may start a regular expression, which this reader does not read (write the pattern as new RegExp('...'))";
    }
    if (char === '\\') {
      return 'a name spelled with a \\u escape, which hides what it calls';
    }
    if (/[0-9]/u.test(char) || (char === '.' && /[0-9]/u.test(this.text[this.at + 1] ?? ''))) {
      return this.readNumber();
    }
    if (NAME_START.test(char)) {
      return this.readName();
    }
    return this.readPunct(char);
  }

  /**
   * Whether the last token surely ends a value, so a `/` after it divides: a number, a string, a whole template, `]`,
   * a `)` that closes no `if`/`while`/`for`/`with` header, a member name after `.` or `?.`, or a name that is no
   * keyword. After anything else (the start, `}`, `++`, `--`, a header's `)`, a keyword, an operator) a `/` may start a
   * regular expression, and the file is refused rather than read the wrong way (fail closed).
   */
  private previousEndsValue(): boolean {
    const previous = this.tokens.at(-1);
    if (previous === undefined) {
      return false;
    }
    switch (previous.kind) {
      case 'number':
      case 'string':
      case 'template':
        return true;
      case 'name': {
        const before = this.tokens.at(-2);
        const member = before?.kind === 'punct' && (before.text === '.' || before.text === '?.');
        return member || !NOT_VALUE_WORDS.has(previous.text);
      }
      case 'punct':
        return previous.text === ']' || (previous.text === ')' && !this.headerCloses.has(previous));
    }
  }

  /** Whether a `(` read now opens a statement header: after `if`, `while`, `for` or `with`, or `for await`. */
  private opensHeader(): boolean {
    const previous = this.tokens.at(-1);
    if (previous?.kind !== 'name') {
      return false;
    }
    const before = this.tokens.at(-2);
    if (before?.kind === 'punct' && (before.text === '.' || before.text === '?.')) {
      return false;
    }
    if (previous.text === 'await') {
      return before?.kind === 'name' && before.text === 'for';
    }
    return HEADER_KEYWORDS.has(previous.text);
  }

  private skipLine(): void {
    while (this.at < this.text.length && this.text[this.at] !== '\n') {
      this.at += 1;
    }
  }

  private skipBlockComment(): string | undefined {
    const end = this.text.indexOf('*/', this.at + 2);
    if (end < 0) {
      return 'a block comment is not closed';
    }
    this.line += (this.text.slice(this.at, end).match(/\n/gu) ?? []).length;
    this.at = end + 2;
    return undefined;
  }

  /** A quoted string, which must close on its line; its raw text between the quotes is its value as checked. */
  private readString(quote: string): string | undefined {
    const line = this.line;
    let at = this.at + 1;
    while (at < this.text.length) {
      const char = this.text[at];
      if (char === '\\') {
        if (this.text[at + 1] === '\n') {
          return 'a string runs on past its line';
        }
        at += 2;
        continue;
      }
      if (char === '\n') {
        return 'a string is not closed on its line';
      }
      if (char === quote) {
        this.tokens.push({ kind: 'string', value: this.text.slice(this.at + 1, at), line });
        this.at = at + 1;
        return undefined;
      }
      at += 1;
    }
    return 'a string is not closed';
  }

  /** A template's text up to its closing backtick, or up to a `${`, after which its code is read as code. */
  private readTemplateText(): string | undefined {
    while (this.at < this.text.length) {
      const char = this.text[this.at];
      if (char === '\\') {
        this.line += this.text[this.at + 1] === '\n' ? 1 : 0;
        this.at += 2;
        continue;
      }
      if (char === '\n') {
        this.line += 1;
      }
      if (char === '`') {
        this.at += 1;
        return undefined;
      }
      if (char === '$' && this.text[this.at + 1] === '{') {
        this.braces.push(true);
        this.tokens.push({ kind: 'punct', text: '${', line: this.line });
        this.at += 2;
        return undefined;
      }
      this.at += 1;
    }
    return 'a template literal is not closed';
  }

  /**
   * A number literal, ending where Node's does: a radix prefix with its digits, or digits with at most one `.`, an
   * exponent and a `n`. So `0..constructor` and `1.5.x` read as a number, then `.`, then the member name (C5).
   */
  private readNumber(): undefined {
    const radix = /0[xXoObB][0-9a-fA-F_]*n?/uy;
    radix.lastIndex = this.at;
    const decimal = /[0-9_]*(?:\.[0-9_]*)?(?:[eE][+-]?[0-9_]+)?n?/uy;
    decimal.lastIndex = this.at;
    const matched = radix.exec(this.text) ?? decimal.exec(this.text);
    this.at += matched?.[0].length ?? 1;
    this.tokens.push({ kind: 'number', line: this.line });
    return undefined;
  }

  private readName(): string | undefined {
    const start = this.at;
    this.at += 1;
    while (this.at < this.text.length && NAME_PART.test(this.text[this.at] ?? '')) {
      this.at += 1;
    }
    if (this.text[this.at] === '\\') {
      return 'a name spelled with a \\u escape, which hides what it calls';
    }
    this.tokens.push({ kind: 'name', text: this.text.slice(start, this.at), line: this.line });
    return undefined;
  }

  /**
   * A punctuator; `{` and `}` kept in step with the template `${` they may close, `(` and `)` with the statement header
   * they may open and close. A `}` that closes a `${` goes back into the template's text, so it is a template token.
   * Any other character is one token. An HTML-like comment marker is refused: CommonJS or HTML reads it as a comment.
   */
  private readPunct(char: string): string | undefined {
    HTML_COMMENT_MARK.lastIndex = this.at;
    if (HTML_COMMENT_MARK.test(this.text)) {
      return 'an HTML-like comment marker (<!--, --> or --!>), which CommonJS or HTML reads as a comment';
    }
    const text = PUNCTUATORS.find((punct) => this.text.startsWith(punct, this.at)) ?? char;
    this.at += text.length;
    if (text === '{') {
      this.braces.push(false);
    } else if (text === '}' && this.braces.pop() === true) {
      this.tokens.push({ kind: 'template', line: this.line });
      return this.readTemplateText();
    } else if (text === '(') {
      this.parens.push(this.opensHeader());
    }
    const token: Token = { kind: 'punct', text, line: this.line };
    if (text === ')' && this.parens.pop() === true) {
      this.headerCloses.add(token);
    }
    this.tokens.push(token);
    return undefined;
  }
}

/**
 * The `node:` modules that can run code outside the pin, each with what the reviewer must clear (C3). A data step may
 * need one, so the audit names it rather than refusing the file.
 */
const RUNS_OTHER_CODE: ReadonlyMap<string, string> = new Map([
  ['node:child_process', 'starts other programs'],
  ['node:module', 'can load files the pin does not cover (createRequire, register)'],
  ['node:vm', 'runs code from strings'],
  ['node:worker_threads', 'runs code in a worker, from a file or a string'],
  ['node:cluster', 'starts other Node processes'],
  ['node:wasi', 'runs WebAssembly'],
  ['node:inspector', 'can run code in this process'],
]);

/**
 * The names that reach code run outside the pin, each with what the reviewer must clear (C3). Each is noted wherever it
 * appears, called or not, since a value can be called later (`(0, eval)(...)`, `Reflect.construct(Function, ...)`); a
 * data step names none of them, so a note costs it nothing.
 */
const RUNS_CODE_NAMES: ReadonlyMap<string, string> = new Map([
  ['eval', 'runs code from a string'],
  ['Function', 'builds a function from a string'],
  ['constructor', 'reaches Function (or AsyncFunction) from any value, which builds a function from a string'],
  ['_compile', 'runs a string as a module'],
  ['createRequire', 'makes a require that can load any file'],
  ['dlopen', 'loads a native library'],
  ['getBuiltinModule', 'loads a built-in by name, which may be one that runs other code'],
  ['_load', 'loads any file through the module loader'],
]);

/**
 * The names that reach the CommonJS loader with no `require` token (the module wrapper's arguments, its module, and
 * process.mainModule); a data step needs none of them, so each is refused, as a member and a computed literal too.
 */
const LOADER_NAMES = new Set(['arguments', 'module', 'mainModule']);

/** The refusal of a loader name on `line`. */
function loaderNameRefusal(line: number, name: string): string {
  return `line ${line}: ${name} reaches the CommonJS loader with no require; a Node step uses none of arguments, module, mainModule and require.main`;
}

/** What the audit found in a Node step: why it is refused, if it is, and the run-other-code uses for the reviewer. */
export interface NodeStepRead {
  readonly refused: readonly string[];
  readonly notes: readonly string[];
}

/** Why a module specifier fails C1, in words: what it reaches other than a `node:` built-in. */
function specifierKind(specifier: string): string {
  if (specifier.includes('\\')) {
    return 'spelled with an escape';
  }
  if (/^(?:\.|\/|[A-Za-z]:)/u.test(specifier)) {
    return 'a path to another file';
  }
  if (specifier.startsWith('#')) {
    return "a name a package.json's imports map resolves";
  }
  if (/^[A-Za-z][\w+.-]*:/u.test(specifier)) {
    return 'a URL';
  }
  return 'a bare name, a package or a built-in written without node:';
}

/** Reads the token list for C1-C3. */
class StepReader {
  readonly refused: string[] = [];
  readonly notes: string[] = [];
  private readonly tokens: readonly Token[];

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  read(): NodeStepRead {
    this.tokens.forEach((token, at) => this.readAt(token, at));
    return { refused: this.refused, notes: this.notes };
  }

  private punctAt(at: number, text: string): boolean {
    const token = this.tokens[at];
    return token?.kind === 'punct' && token.text === text;
  }

  private nameAt(at: number, text: string): boolean {
    const token = this.tokens[at];
    return token?.kind === 'name' && token.text === text;
  }

  /** Whether the token at `at` is a member name (after `.` or `?.`), not a name of its own. */
  private isMember(at: number): boolean {
    return this.punctAt(at - 1, '.') || this.punctAt(at - 1, '?.');
  }

  /** Checks a specifier string token against C1, noting a run-other-code built-in for the reviewer (C3). */
  private specifier(token: Token & { readonly kind: 'string' }): void {
    const value = token.value;
    if (!value.startsWith('node:') || value.includes('\\')) {
      this.refused.push(`line ${token.line}: '${value}' is ${specifierKind(value)}`);
      return;
    }
    const why = RUNS_OTHER_CODE.get(value);
    if (why !== undefined) {
      this.notes.push(`line ${token.line}: ${value} ${why}`);
    }
  }

  /** The call at `open` (its `(`) when it takes one string literal alone (C2), checked as a specifier; refused otherwise. */
  private literalCall(open: number, what: string): void {
    const argument = this.tokens[open + 1];
    if (argument?.kind === 'string' && this.punctAt(open + 2, ')')) {
      this.specifier(argument);
      return;
    }
    this.refused.push(`line ${this.tokens[open]?.line ?? 0}: ${what}(...) takes something other than one 'node:...' string alone`);
  }

  /**
   * A computed member `x['require']` or `x['<run-code name>']` reaches the same loader as its dotted spelling, with
   * no name token the reader would see, so it is noted for the reviewer (C3); a loader name is refused, as dotted.
   */
  private readComputed(token: Token & { readonly kind: 'string' }, at: number): void {
    if (!this.punctAt(at - 1, '[') || !this.punctAt(at + 1, ']')) {
      return;
    }
    if (LOADER_NAMES.has(token.value)) {
      this.refused.push(loaderNameRefusal(token.line, token.value));
      return;
    }
    if (token.value === 'require') {
      this.notes.push(`line ${token.line}: ['require'] reaches require by a computed name`);
      return;
    }
    const why = RUNS_CODE_NAMES.get(token.value);
    if (why !== undefined) {
      this.notes.push(`line ${token.line}: ['${token.value}'] ${why}`);
    }
  }

  private readAt(token: Token, at: number): void {
    if (token.kind === 'string') {
      this.readComputed(token, at);
      return;
    }
    if (token.kind !== 'name') {
      return;
    }
    if (LOADER_NAMES.has(token.text)) {
      this.refused.push(loaderNameRefusal(token.line, token.text));
      return;
    }
    const member = this.isMember(at);
    const next = this.tokens[at + 1];
    if (token.text === 'from' && !member && next?.kind === 'string') {
      this.specifier(next);
    } else if (token.text === 'import' && !member) {
      this.readImport(at, next);
    } else if (token.text === 'require') {
      this.readRequire(at);
    } else {
      const why = RUNS_CODE_NAMES.get(token.text);
      if (why !== undefined) {
        this.notes.push(`line ${token.line}: ${token.text} ${why}`);
      }
    }
  }

  /** `import '<x>'`, `import(<x>)` and `import.meta.resolve(<x>)`; a static `import .. from '<x>'` is read at its `from`. */
  private readImport(at: number, next: Token | undefined): void {
    if (next?.kind === 'string') {
      this.specifier(next);
    } else if (this.punctAt(at + 1, '(')) {
      this.literalCall(at + 1, 'import');
    } else if (this.punctAt(at + 1, '.') && this.nameAt(at + 2, 'meta') && this.punctAt(at + 3, '.') && this.nameAt(at + 4, 'resolve') && this.punctAt(at + 5, '(')) {
      this.literalCall(at + 5, 'import.meta.resolve');
    }
  }

  /**
   * `require('<x>')`, `require.resolve('<x>')` and a member `.require('<x>')` (module.require); `require.main` is the
   * step's own module object, so it is refused as `module` is. A require used any other way (passed on, renamed,
   * `module.require` kept as a value) is refused, since a call through its new name would load what the check cannot see.
   */
  private readRequire(at: number): void {
    if (this.punctAt(at + 1, '(')) {
      this.literalCall(at + 1, 'require');
    } else if (this.punctAt(at + 1, '.') && this.nameAt(at + 2, 'resolve') && this.punctAt(at + 3, '(')) {
      this.literalCall(at + 3, 'require.resolve');
    } else if (this.punctAt(at + 1, '.') && this.nameAt(at + 2, 'main')) {
      this.refused.push(loaderNameRefusal(this.tokens[at]?.line ?? 0, 'require.main'));
    } else {
      this.refused.push(`line ${this.tokens[at]?.line ?? 0}: require is used other than called with one 'node:...' string`);
    }
  }
}

/** What the Node step with `text` loads: why it is refused under C1 and C2, and the C3 uses the reviewer must clear. */
export function readNodeStep(text: string): NodeStepRead {
  const lexed = new Lexer(text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text).read();
  if (!lexed.ok) {
    return { refused: [`line ${lexed.line}: ${lexed.why}, so its code cannot be told from its strings and comments`], notes: [] };
  }
  return new StepReader(lexed.tokens).read();
}

/**
 * Why `audit --file` refuses the Node step at `path`, naming each load it found and the route instead; undefined when
 * it loads only `node:` built-ins, each by a literal.
 */
export function nodeStepProblem(path: string, read: NodeStepRead): string | undefined {
  if (read.refused.length === 0) {
    return undefined;
  }
  return (
    `${path} is not one self-contained file: ${read.refused.join('; ')}. A Node hand step loads only node: built-ins, each ` +
    "named by a literal 'node:...' string, so the audited file is all that runs; a step that needs a package or " +
    'another file runs from a repository with its own lockfile, through teamrig queue, not as a hand step'
  );
}
