import { ASSIGNMENT_LIKE, NAME, SETS_NAME, setsNamesUnseen, unquotedBindingName } from './setters.ts';
import type { Redirection, ShellCommand, ShellParse, ShellWord, WordPart } from './tokenizer.ts';

/** A heredoc's operator, `<<` or `<<-` with any descriptor; its target is the delimiter, never expanded. */
export const HEREDOC_OPERATOR = /^\d*<<-?$/;

/**
 * bash keywords that can set a variable in a way this module does not follow (`case`, a function, a `[[ =~ ]]`
 * match). One anywhere in a line keeps every variable of that line unresolved, except the keywords of a `for`,
 * `while` or `until` loop, an `if`, a `{ }` group and a `!` where they start a command (see {@link Compounds}).
 * Builtins that can (`read`, `declare`, `eval`) are the shared rule's, {@link setsNamesUnseen}.
 */
const UNSAFE_KEYWORDS: ReadonlySet<string> = new Set([
  ...['if', 'then', 'elif', 'else', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select', 'function'],
  ...['{', '}', '[[', ']]', '!', 'time', 'coproc'],
]);
/** Variables bash itself sets or reads in a special way; a line never resolves them. */
const SHELL_NAMES: ReadonlySet<string> = new Set([
  ...['_', 'IFS', 'PWD', 'OLDPWD', 'RANDOM', 'SRANDOM', 'SECONDS', 'LINENO', 'EPOCHSECONDS', 'EPOCHREALTIME', 'HISTCMD'],
  ...['FUNCNAME', 'GROUPS', 'DIRSTACK', 'PIPESTATUS', 'REPLY', 'OPTARG', 'OPTIND', 'OPTERR', 'SHLVL', 'UID', 'EUID', 'PPID'],
  ...['HOSTNAME', 'HOSTTYPE', 'MACHTYPE', 'OSTYPE', 'SHELLOPTS', 'MAPFILE', 'COPROC', 'COLUMNS', 'LINES'],
]);
const SHELL_PREFIXES = /^(?:BASH|COMP_|READLINE_)/;
/**
 * Unquoted value text bash assigns as written: no blank, tilde, quote, `$`, `=` or shell operator. A glob
 * (`*`, `?`, `[...]`) stays as written too, as bash never matches file names in an assignment; only an unquoted
 * expansion of the value later does (see {@link PatternReading}).
 */
const UNQUOTED_VALUE = /^[A-Za-z0-9._/:+@*?[\]-]*$/;
/** Text that makes an unquoted expansion a file name pattern: a glob, an extglob group or a backslash. */
const PATTERN_TEXT = /[*?[(\\]/;
/** The blanks bash splits an unquoted expansion at; a line that sets IFS resolves nothing. */
const FIELD_BREAKS = /[ \t\n]+/;
/** A `{NAME}` word, as in `exec {NAME}>file`, which stores a file descriptor number in NAME. */
const NAMED_FD = /^\{([A-Za-z_]\w*)\}$/;
/**
 * The most copies of a loop body the resolver reads, one per value (nested loops multiply): a longer list keeps its
 * variable unresolved, as it was before loops were read (T3148).
 */
const MAX_LOOP_COPIES = 16;

/**
 * What an unquoted expansion whose value is a file name pattern (`X=~/.t*; rm $X`) becomes, which bash matches
 * against the files there when it runs. `unresolved` keeps the word as written, for a reader that needs the
 * names bash hands on (the push guard: a ref named by a pattern is no ref it can hold). `kept` puts the pattern
 * in the word as unquoted text, for a reader that holds a pattern to the places it can reach (the install
 * guard, T5369).
 */
export type PatternReading = 'unresolved' | 'kept';

/** How a command hands over to the next one, read from its terminator. */
type Link = 'sequence' | 'and' | 'or' | 'pipe' | 'background' | 'other';

const OPERATOR_LINKS: ReadonlyMap<string, Link> = new Map<string, Link>([
  [';', 'sequence'],
  ['&&', 'and'],
  ['||', 'or'],
  ['|', 'pipe'],
  ['|&', 'pipe'],
  ['&', 'background'],
]);

/** A piece of a binding's value: text, or a variable, which gives the value it holds when the statement runs. */
export type ValuePart = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'variable'; readonly name: string };

/** A piece of a variable's value where it is used: text, or a variable only known when it runs, as written. */
export type ValuePiece = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'unknown'; readonly written: string };

/** One name a binding statement sets. */
interface Binding {
  readonly name: string;
  readonly value: readonly ValuePart[];
}

/** A name's one value in the line and the commands that set it. */
interface Bound {
  readonly value: readonly ValuePart[];
  readonly at: readonly number[];
}

/**
 * A `for NAME in WORDS` loop whose words are all literal, which bash gives NAME one at a time: the header's index,
 * and the first and last command of its body, between `do` and `done`.
 */
interface LiteralLoop {
  readonly name: string;
  readonly values: readonly string[];
  readonly header: number;
  readonly from: number;
  readonly to: number;
}

/**
 * A command whose program a variable names: its index, its words after any keyword that starts it, and the
 * {@link LineBindings.cut} it sets when it turns out to set variables unseen.
 */
interface Deferred {
  readonly index: number;
  readonly words: readonly ShellWord[];
  readonly cut: number;
}

/**
 * What a line binds: each bound name, every name it assigns in any form, the commands whose program a
 * variable names, checked once those resolve, and the cut: the first command a program that may set
 * variables unseen can reach, from which nothing resolves (the number of commands when there is none).
 */
interface LineBindings {
  readonly bound: ReadonlyMap<string, Bound>;
  readonly assigned: ReadonlySet<string>;
  readonly deferred: readonly Deferred[];
  readonly cut: number;
  /** The literal loops whose variable nothing else in the line assigns. */
  readonly loops: readonly LiteralLoop[];
  /** Each command inside a `name() { }` function body, and the index of the outermost definition holding it. */
  readonly functions: ReadonlyMap<number, number>;
  /**
   * True when a function body may run with bindings other than those made before its definition: a program that
   * may set variables unseen runs anywhere but as the line's last command, or is that command and does more than
   * call a function by its bare name (see {@link callsFunctionPlainly}).
   */
  readonly bodiesUnclear: boolean;
}

/**
 * Replaces each plain `$NAME` or `${NAME}` in a parsed bash line's commands with the value an earlier binding
 * statement of the same line provably gave it (see {@link LiteralBindings}), split into words where bash splits
 * it. A word with a variable left unresolved stays as it was; a resolved word has no parts, and is dynamic only
 * where the value holds a variable only known when it runs. `home` is the folder HOME names when the line
 * starts, given where the caller knows it: then `$HOME`, and a value's leading `~`, which bash expands to it,
 * resolve too while the line assigns HOME nowhere. Redirection targets resolve the same way, so `cat > $S/x`
 * writes to the same file as `cat > /s/x` once `S=/s` (see {@link LiteralBindings.resolveRedirection}).
 * `patterns` says what an unquoted expansion of a pattern value becomes (see {@link PatternReading}). A `for`
 * loop over literal words gives its body once per word, with the loop's variable resolved to it, when the body
 * reads that variable (T3148): each push it runs is judged by its own refspec. A `name() { }` function body sees
 * a binding that surely ran before its definition, as every call comes after it.
 */
export function resolveLiteralVariables(parsed: ShellParse, home?: string, patterns: PatternReading = 'unresolved'): readonly ShellCommand[] {
  return (parsed.readings ?? [parsed]).flatMap((reading) => LiteralBindings.read(reading, home, patterns).resolveCommands());
}

/**
 * The values a bash line gives its variables, and where they surely hold. It trusts only a binding statement
 * (a command of nothing but `NAME=value` words, or `export` with such words and bare names), with no
 * redirection, whose value is unquoted text bash keeps as written, a leading `~` or `~/`, quoted text and plain
 * variables (in quotes, for `export`), and only for a name the line sets nowhere else, or always to the same
 * text. A name also assigned in any other form (`NAME=x cmd`, `NAME+=`, `{NAME}>`, a value with a substitution
 * or any other tilde, a `for` loop's variable but in the body of a literal loop it gives one value at a time, a
 * binding inside a compound command or after `!`) is not resolved. A program that can set variables unseen (see {@link UNSAFE_KEYWORDS} and {@link setsNamesUnseen}, or a program a variable names
 * that is not known or is one of those) leaves every command from it on unresolved, or from the start of the
 * outermost compound command holding it, which may run it again before an earlier command of its body; the
 * commands before it ran first, so it cannot change what they read. Array elements, IFS, and what
 * {@link ShellParse.bindingsUnclear} flags leave the whole line unresolved. A value holds at a later command
 * only when that command surely runs after the statement, in the same shell or in a subshell started after it;
 * a variable in a value gives what it held when the statement ran, and HOME, which the line never assigns, what
 * the shell started with.
 */
class LiteralBindings {
  private readonly commands: readonly ShellCommand[];
  private readonly bound: ReadonlyMap<string, Bound>;
  /** The values names the line never assigns hold from its start: HOME, when the caller knows it. */
  private readonly inherited: ReadonlyMap<string, string>;
  /** The first command where nothing resolves; see {@link LineBindings.cut}. */
  private readonly cut: number;
  private readonly patterns: PatternReading;
  private readonly loops: readonly LiteralLoop[];
  private readonly functions: ReadonlyMap<number, number>;
  /** See {@link LineBindings.bodiesUnclear}. */
  private readonly bodiesUnclear: boolean;

  private constructor(
    commands: readonly ShellCommand[],
    bound: ReadonlyMap<string, Bound>,
    inherited: ReadonlyMap<string, string>,
    cut: number,
    patterns: PatternReading,
    compounds: Pick<LineBindings, 'loops' | 'functions' | 'bodiesUnclear'>,
  ) {
    this.commands = commands;
    this.bound = bound;
    this.inherited = inherited;
    this.cut = cut;
    this.patterns = patterns;
    this.loops = compounds.loops;
    this.functions = compounds.functions;
    this.bodiesUnclear = compounds.bodiesUnclear;
  }

  static read(parsed: ShellParse, home: string | undefined, patterns: PatternReading): LiteralBindings {
    const line = parsed.bindingsUnclear ? undefined : boundNames(parsed.commands);
    if (line === undefined) {
      return new LiteralBindings(parsed.commands, new Map(), new Map(), 0, patterns, { loops: [], functions: new Map(), bodiesUnclear: true });
    }
    // A Windows home goes to bash with forward slashes, which keep an unquoted `$HOME` from reading as a pattern.
    const inherited = home === undefined || line.assigned.has('HOME') ? new Map<string, string>() : new Map([['HOME', home.replaceAll('\\', '/')]]);
    const bindings = new LiteralBindings(parsed.commands, line.bound, inherited, line.cut, patterns, line);
    // In line order: each one before the first that sets variables unseen resolves with every binding before it.
    for (const { index, words, cut } of line.deferred) {
      const resolved = bindings.resolveWords(words, index);
      if (expandedSetsVariablesUnseen(resolved)) {
        const bodiesUnclear = line.bodiesUnclear || cut < parsed.commands.length || !callsFunctionPlainly(resolved);
        return new LiteralBindings(parsed.commands, line.bound, inherited, Math.min(line.cut, cut), patterns, { ...line, bodiesUnclear });
      }
    }
    return bindings;
  }

  /** The line's commands with their variables resolved, and each literal loop's body once per value it reads. */
  resolveCommands(): readonly ShellCommand[] {
    return this.expand(0, this.commands.length - 1, new Map(), 1);
  }

  /**
   * Commands `from` to `to`, resolved where the loop variables in `looped` hold one value each, with `copies`
   * copies of them read already. A loop past the cut, or whose copies would pass {@link MAX_LOOP_COPIES}, is read
   * once with its variable unresolved.
   */
  private expand(from: number, to: number, looped: ReadonlyMap<string, string>, copies: number): readonly ShellCommand[] {
    const resolved: ShellCommand[] = [];
    let index = from;
    while (index <= to) {
      const command = this.commands[index];
      if (command !== undefined) {
        resolved.push({
          ...command,
          words: this.resolveWords(command.words, index, looped),
          redirections: command.redirections.map((redirection) => this.resolveRedirection(redirection, index, looped)),
        });
      }
      const loop = this.loops.find((candidate) => candidate.header === index);
      const total = copies * (loop?.values.length ?? 1);
      if (loop !== undefined && loop.header < this.cut && total <= MAX_LOOP_COPIES && this.reads(loop)) {
        for (const value of loop.values) {
          resolved.push(...this.expand(loop.from, loop.to, new Map([...looped, [loop.name, value]]), total));
        }
        index = loop.to;
      }
      index += 1;
    }
    return resolved;
  }

  /** True when a command in `loop`'s body reads its variable. */
  private reads(loop: LiteralLoop): boolean {
    return this.commands
      .slice(loop.from, loop.to + 1)
      .some((command) => command.words.some((word) => (word.parts ?? []).some((part) => part.kind === 'variable' && part.name === loop.name)));
  }

  /**
   * The words of command `index` with their variables replaced by the values that hold there; a loop variable in
   * `looped` holds the one value given.
   */
  resolveWords(words: readonly ShellWord[], index: number, looped: ReadonlyMap<string, string> = new Map()): readonly ShellWord[] {
    return words.flatMap((word) => this.resolve(word, index, looped));
  }

  /**
   * `redirection` at command `index` with its target resolved, when bash expands it to one word. A heredoc's
   * delimiter stays as written, as bash never expands it; a target that splits into more words, which bash
   * refuses as an ambiguous redirect, or that does not resolve, stays as it was.
   */
  private resolveRedirection(redirection: Redirection, index: number, looped: ReadonlyMap<string, string>): Redirection {
    const { target } = redirection;
    if (target === undefined || HEREDOC_OPERATOR.test(redirection.operator)) {
      return redirection;
    }
    const [only, ...more] = this.resolve(target, index, looped);
    return only === undefined || more.length > 0 ? redirection : { ...redirection, target: only };
  }

  /** The words `word` becomes at command `index`, or `word` itself when a variable in it does not resolve. */
  private resolve(word: ShellWord, index: number, looped: ReadonlyMap<string, string>): readonly ShellWord[] {
    if (!word.dynamic || word.parts === undefined) {
      return [word];
    }
    const fields = new Fields(this.patterns);
    for (const part of word.parts) {
      // A loop value obeys the same cut as a binding: a function body defined in the loop may be called after a
      // program that sets the variable unseen, so it reads the loop value only where valueAt could resolve.
      const loopValue = part.kind === 'text' || this.unresolvableAt(index) ? undefined : looped.get(part.name);
      const value = part.kind === 'text' ? undefined : loopValue === undefined ? this.valueAt(part.name, index) : [{ kind: 'text' as const, text: loopValue }];
      if (part.kind === 'text') {
        fields.addText(part.text, part.quoted);
      } else if (value === undefined || !fields.addValue(value, part.quoted)) {
        return [word];
      }
    }
    const words = fields.finish();
    return words.length > 0 ? words : [word];
  }

  /**
   * The value `name` holds at command `index`; a variable in it gives what it held when its statement ran. In a
   * function body, a binding holds when it surely ran before the definition: a call can only come after that, and the
   * line gives the name no other value (T3148). Its call may come after a program that sets variables unseen, or be
   * that program, so a body resolves nothing where {@link LineBindings.bodiesUnclear} holds.
   */
  private valueAt(name: string, index: number): readonly ValuePiece[] | undefined {
    if (this.unresolvableAt(index)) {
      return undefined;
    }
    const definedAt = this.functions.get(index);
    const inherited = this.inherited.get(name);
    if (inherited !== undefined) {
      return [{ kind: 'text', text: inherited }];
    }
    const bound = this.bound.get(name);
    const from = definedAt ?? index;
    const at = bound?.at.find((statement) => statement < from && this.reaches(statement, from));
    if (bound === undefined || at === undefined) {
      return undefined;
    }
    return bound.value.flatMap((part): readonly ValuePiece[] =>
      part.kind === 'text' ? [part] : (this.valueAt(part.name, at) ?? [{ kind: 'unknown', written: `\${${part.name}}` }]),
    );
  }

  /**
   * True when no variable resolves at command `index`: it is at or past the cut, or it sits in a function body
   * that may run with other bindings (see {@link LineBindings.bodiesUnclear}).
   */
  private unresolvableAt(index: number): boolean {
    return index >= this.cut || (this.functions.has(index) && this.bodiesUnclear);
  }

  /**
   * True when the binding statement at `from` has surely run whenever the command at `to` runs: in the same
   * shell, or in a subshell (a `( )` group or a substitution) started after it, which starts with a copy of
   * its variables. Read on the list the statement's shell runs (see {@link listItems}).
   */
  private reaches(from: number, to: number): boolean {
    const statement = this.commands[from];
    const target = this.commands[to];
    if (statement === undefined || target === undefined || !runsInside(target, statement)) {
      return false;
    }
    const items = listItems(this.commands, statement);
    const start = items.findIndex((item) => item.last === from);
    const end = items.findIndex((item) => item.first <= to && to <= item.last);
    const between = start < 0 || end <= start ? [] : items.slice(start, end).map((item) => item.link);
    // A pipeline runs each of its commands in a subshell of its own.
    if (between.length === 0 || between[0] === 'pipe' || between.includes('other')) {
      return false;
    }
    if (startsList(items, start)) {
      // It runs whenever its list does, and that list must not be a background job.
      return between.find((link) => link === 'sequence' || link === 'background') !== 'background';
    }
    return insideAndList(items, start) && between.every((link) => link === 'and' || link === 'pipe');
  }
}

/** One item of the list a shell runs: a command with the substitutions it holds, or a whole `( )` group. */
interface ListItem {
  /** The first command it covers: the first of its substitutions, which come before the command holding them. */
  readonly first: number;
  readonly last: number;
  /** How it hands over to the next item; for a group, the link after its `)`. */
  readonly link: Link;
  /** The subshell a `( )` group opens. */
  readonly group?: number;
}

/**
 * The list the shell `shell` runs in sits in, in order: each of its own commands, with the substitutions it holds,
 * and each `( )` group inside it as one item. A group keeps the nesting of the shell around it while a
 * substitution adds one, which tells them apart.
 */
function listItems(commands: readonly ShellCommand[], shell: ShellCommand): readonly ListItem[] {
  const depth = shell.subshells.length;
  const inside = [...commands.entries()].filter(([, command]) => runsInside(command, shell));
  const groups = new Set(inside.flatMap(([, command]) => (command.nesting === shell.nesting ? command.subshells.slice(depth, depth + 1) : [])));
  const items: ListItem[] = [];
  let held: number | undefined;
  for (const [index, command] of inside) {
    const child = command.subshells[depth];
    const link = linkOf(command.terminator);
    const previous = items.at(-1);
    if (child !== undefined && !groups.has(child)) {
      held ??= index;
    } else if (child !== undefined && previous?.group === child) {
      items[items.length - 1] = { ...previous, last: index, link };
    } else {
      items.push(child === undefined ? { first: held ?? index, last: index, link } : { first: held ?? index, last: index, link, group: child });
      held = undefined;
    }
  }
  return items;
}

/** True when the item at `at` starts a list: first in its shell, or after `;`, `&` or a newline. */
function startsList(items: readonly ListItem[], at: number): boolean {
  const link = items[at - 1]?.link;
  return link === undefined || link === 'sequence' || link === 'background';
}

/** True when the item at `at` follows `&&` and every link back to the start of its list is `&&` or a pipe. */
function insideAndList(items: readonly ListItem[], at: number): boolean {
  if (items[at - 1]?.link !== 'and') {
    return false;
  }
  for (let index = at - 1; index >= 0; index -= 1) {
    const link = items[index]?.link;
    if (link !== 'and' && link !== 'pipe') {
      return false;
    }
    if (startsList(items, index)) {
      return true;
    }
  }
  return false;
}

/**
 * The words one word expands to: its own text and quoted values join the current word, while an unquoted value
 * splits at blanks, and a word only an unquoted value made, left empty, disappears. A variable only known when
 * it runs stays one dynamic piece of the current word, however bash would split it.
 */
export class Fields {
  private readonly words: ShellWord[] = [];
  private text = '';
  private dynamic = false;
  /** True once the current word surely exists: it holds text, or a quote, which keeps even an empty word. */
  private present = false;
  private readonly patterns: PatternReading;

  constructor(patterns: PatternReading) {
    this.patterns = patterns;
  }

  addText(text: string, quoted: boolean): void {
    this.text += text;
    this.present ||= quoted || text !== '';
  }

  /** Adds a variable's value; false when, unquoted, it would be a file name pattern its reading leaves unresolved. */
  addValue(value: readonly ValuePiece[], quoted: boolean): boolean {
    this.present ||= quoted;
    for (const piece of value) {
      if (piece.kind === 'unknown') {
        this.text += piece.written;
        this.dynamic = true;
        this.present = true;
      } else if (quoted) {
        this.addText(piece.text, true);
      } else if (this.patterns === 'unresolved' && PATTERN_TEXT.test(piece.text)) {
        return false;
      } else {
        const [head = '', ...rest] = piece.text.split(FIELD_BREAKS);
        this.addText(head, false);
        for (const field of rest) {
          this.close();
          this.addText(field, false);
        }
      }
    }
    return true;
  }

  finish(): readonly ShellWord[] {
    this.close();
    return this.words;
  }

  private close(): void {
    if (this.present) {
      this.words.push({ text: this.text, dynamic: this.dynamic });
    }
    this.text = '';
    this.dynamic = false;
    this.present = false;
  }
}

/**
 * Each name the line binds to one value before its cut, with the statements that bind it, and the commands
 * whose program a variable names; undefined when the line can set variables unseen in a way no cut bounds:
 * a keyword out of place, a compound left open, or an array element or IFS set before the cut.
 */
function boundNames(commands: readonly ShellCommand[]): LineBindings | undefined {
  const statements = new Map<string, { readonly value: readonly ValuePart[]; readonly at: number }[]>();
  /** How many times each name is assigned in a form other than a binding statement the line follows. */
  const tainted = new Map<string, number>();
  const taint = (name: string): void => {
    tainted.set(name, (tainted.get(name) ?? 0) + 1);
  };
  const deferred: Deferred[] = [];
  const loops: LiteralLoop[] = [];
  const functions = new Map<number, number>();
  const events: CompoundEvents = {
    taint,
    closeLoop: (loop) => loops.push(loop),
    closeFunction: (definedAt, to) => {
      // An outer function closes last and takes over its inner ones' bodies: an inner function is defined only when
      // the outer one runs, so a binding that ran before the outer definition ran before the inner body too.
      for (let at = definedAt + 1; at <= to; at++) {
        functions.set(at, definedAt);
      }
    },
  };
  const compounds = new Compounds();
  let lineCut = commands.length;
  let bodiesUnclear = false;
  for (const [index, command] of commands.entries()) {
    const entered = compounds.enter(command, index, functionHeaderBefore(commands, index), events);
    if (entered === undefined) {
      return undefined;
    }
    if (index >= lineCut) {
      // Nothing from the cut on resolves, so what it sets cannot change a value that does; its keywords still count.
      continue;
    }
    const { words, followed } = entered;
    // A compound command may run what it holds again, before the commands of its body ahead of it.
    const outermost = compounds.outermostOpener;
    const cut = outermost === undefined ? index + 1 : commands.indexOf(outermost);
    if (programIsVariable(words)) {
      deferred.push({ index, words, cut });
    } else if (setsVariablesUnseen(words)) {
      lineCut = cut;
      // Only the line's last command cuts at the line's end; it may still call a function with other bindings.
      bodiesUnclear = cut < commands.length || !callsFunctionPlainly(words);
      continue;
    }
    const statement = bindingStatement(words, command.redirections.length > 0);
    for (const binding of statement ?? []) {
      if (!followed) {
        // A compound command may run its body any number of times, or never.
        taint(binding.name);
      } else {
        statements.set(binding.name, [...(statements.get(binding.name) ?? []), { value: binding.value, at: index }]);
      }
    }
    for (const word of statement === undefined ? words : []) {
      const assigned = ASSIGNMENT_LIKE.exec(word.text);
      if (assigned?.[2] === '[' || assigned?.[1] === 'IFS') {
        return undefined;
      }
      const name = assigned?.[1] ?? NAMED_FD.exec(word.text)?.[1];
      if (name !== undefined) {
        taint(name);
      }
    }
  }
  if (!compounds.closed) {
    return undefined;
  }
  const bound = new Map<string, Bound>();
  for (const [name, list] of statements) {
    const value = agreedValue(list.map((statement) => statement.value));
    if (value !== undefined && !tainted.has(name)) {
      bound.set(name, { value, at: list.map((statement) => statement.at) });
    }
  }
  // A loop's own header is the one assignment of its variable it may have.
  const literal = loops.filter((loop) => tainted.get(loop.name) === 1 && !statements.has(loop.name) && !SHELL_NAMES.has(loop.name) && !SHELL_PREFIXES.test(loop.name));
  return { bound, assigned: new Set([...statements.keys(), ...tainted.keys()]), deferred, cut: lineCut, loops: literal, functions, bodiesUnclear };
}

/** Words that run the words after them as a command of the same shell, so a function call too: bare, with no option. */
const CALL_WRAPPERS: ReadonlySet<string> = new Set(['eval', 'builtin', 'command', 'time']);

/**
 * True for a command that only calls a function by its bare name through bare {@link CALL_WRAPPERS} (`eval f`,
 * `time f`): it runs the body with the bindings the line made before it. A prefix assignment (`B=main eval f`,
 * `time B=main f`), an argument, a dynamic word or a script read from a file or stdin (`. /dev/stdin <<< f`) may run
 * a body with other bindings (T7064 G1).
 */
function callsFunctionPlainly(words: readonly ShellWord[]): boolean {
  const start = words.findIndex((word) => word.dynamic || !CALL_WRAPPERS.has(word.text));
  const [called, ...rest] = start < 0 ? [] : words.slice(start);
  return start > 0 && called !== undefined && rest.length === 0 && !called.dynamic && NAME.test(called.text);
}

/**
 * The index of the `name()` header right before command `index` in its shell, past the substitutions it holds,
 * which come first: where a `{` there opens that function's body. The keywords that start the header's command
 * (`do f() {`, `then f() {`) are not its name.
 */
function functionHeaderBefore(commands: readonly ShellCommand[], index: number): number | undefined {
  const command = commands[index];
  let at = index - 1;
  while (command !== undefined && (commands[at]?.nesting ?? -1) > command.nesting) {
    at -= 1;
  }
  const header = commands[at];
  const [name, ...rest] = withoutReservedWords(header?.words ?? []);
  return header !== undefined && name !== undefined && rest.length === 0 && !name.dynamic && header.terminator.includes('()') && sameShell(header, command) ? at : undefined;
}

/**
 * A part of a compound command, named by the keyword that starts it: a `for` header up to its `do`, a `while`
 * or `until` condition, an `if` or `elif` condition, a `then`, `else` or `do` body, or a `{ }` group.
 */
type Part = 'for' | 'while' | 'if' | 'then' | 'else' | 'do' | '{';

/** The keywords that open a compound command, and the part each starts. */
const OPENERS: ReadonlyMap<string, Part> = new Map<string, Part>([
  ['if', 'if'],
  ['while', 'while'],
  ['until', 'while'],
  ['{', '{'],
]);

/** The keywords that end one part of a compound command and start the next: the parts each may end, and the part it starts. */
const TURNS: ReadonlyMap<string, { readonly ends: readonly Part[]; readonly starts: Part }> = new Map([
  ['do', { ends: ['for', 'while'], starts: 'do' }],
  ['then', { ends: ['if'], starts: 'then' }],
  ['elif', { ends: ['then'], starts: 'if' }],
  ['else', { ends: ['then'], starts: 'else' }],
]);

/** The keywords that close a compound command, and the parts each may close; nothing may follow them in their command. */
const CLOSERS: ReadonlyMap<string, readonly Part[]> = new Map<string, readonly Part[]>([
  ['done', ['do']],
  ['fi', ['then', 'else']],
  ['}', ['{']],
]);

/** The words {@link Compounds} reads at a command's start: the keywords above, `for`, and `!`, which only negates its status. */
const RESERVED_WORDS: ReadonlySet<string> = new Set([...OPENERS.keys(), ...TURNS.keys(), ...CLOSERS.keys(), 'for', '!']);

/**
 * One open part of a compound command, the command whose keyword opened the compound, a literal loop's own, and
 * for a function body's `{`, the index of the function's `name()` header.
 */
interface OpenPart {
  readonly part: Part;
  readonly opener: ShellCommand;
  readonly loop?: Omit<LiteralLoop, 'from' | 'to'>;
  readonly definedAt?: number;
}

/** What {@link Compounds} reports as it reads a line's keywords. */
interface CompoundEvents {
  /** A name a `for` header assigns. */
  readonly taint: (name: string) => void;
  /** A literal loop, closed with no redirection on its `done`. */
  readonly closeLoop: (loop: LiteralLoop) => void;
  /** A function body closed: its header's index and the body's last command. */
  readonly closeFunction: (definedAt: number, to: number) => void;
}

/** A command's words after the keywords that start it, and whether a binding there is followed. */
interface Entered {
  readonly words: readonly ShellWord[];
  readonly followed: boolean;
}

/**
 * The compound commands open at each command of a line (`for`, `while` and `until` loops, `if` and `{ }`),
 * read from the keywords that start its commands. A binding inside one may run any number of times, or never,
 * so it is not followed; the line's other bindings hold inside and past it. `case`, `select`, functions
 * declared with `function`, and a keyword out of place or in another shell than the one that opened its
 * compound are not followed.
 */
class Compounds {
  /** The open parts, innermost last. */
  private readonly open: OpenPart[] = [];

  /** True when every compound the line opened has closed. */
  get closed(): boolean {
    return this.open.length === 0;
  }

  /** The command whose keyword opened the outermost compound still open, if any. */
  get outermostOpener(): ShellCommand | undefined {
    return this.open[0]?.opener;
  }

  /**
   * Reads the keywords that start `command`, the one at `index`, and tells `events` of a `for` header's variable,
   * each literal loop and function body it closes; `definedAt` is the function header right before it, if any.
   * Returns the words after them (none for a `for` header or a closing keyword); a binding there is not followed
   * inside a compound or after `!`. Undefined for a keyword out of place.
   */
  enter(command: ShellCommand, index: number, definedAt: number | undefined, events: CompoundEvents): Entered | undefined {
    let words = command.words;
    let negated = false;
    let body = definedAt;
    for (let keyword = reservedWord(words[0]); keyword !== undefined; keyword = reservedWord(words[0])) {
      words = words.slice(1);
      if (keyword === 'for') {
        return this.openFor(command, index, words, events.taint) ? { words: [], followed: false } : undefined;
      }
      const closes = CLOSERS.get(keyword);
      if (closes !== undefined) {
        if (words.length > 0 || this.innermost(command, closes) === undefined) {
          return undefined;
        }
        const closed = this.open.pop();
        // A redirection on `done` is read before the loop runs, with the variable's earlier value.
        if (closed?.loop !== undefined && command.redirections.length === 0) {
          events.closeLoop({ ...closed.loop, from: closed.loop.header + 1, to: index - 1 });
        }
        if (closed?.definedAt !== undefined) {
          events.closeFunction(closed.definedAt, index - 1);
        }
        return { words: [], followed: false };
      }
      if (keyword === '!') {
        negated = true;
      } else if (!this.move(command, keyword, keyword === '{' ? body : undefined)) {
        return undefined;
      }
      // Only the command's first keyword can open the body.
      body = undefined;
    }
    return { words, followed: !negated && this.open.length === 0 };
  }

  /**
   * Opens a compound for `keyword`, or turns its innermost part; false when `keyword` does not fit that part.
   * `definedAt` marks a `{` as the body of the function whose header is there.
   */
  private move(command: ShellCommand, keyword: string, definedAt: number | undefined): boolean {
    const opens = OPENERS.get(keyword);
    if (opens !== undefined) {
      this.open.push(definedAt === undefined ? { part: opens, opener: command } : { part: opens, opener: command, definedAt });
      return true;
    }
    const turn = TURNS.get(keyword);
    const current = turn === undefined ? undefined : this.innermost(command, turn.ends);
    if (turn === undefined || current === undefined) {
      return false;
    }
    this.open[this.open.length - 1] = { ...current, part: turn.starts };
    return true;
  }

  /**
   * Opens a `for NAME [in WORDS]` header, the command at `index`, and taints NAME; false for any other form, such
   * as `for ((`. A header whose words are all literal opens a literal loop.
   */
  private openFor(command: ShellCommand, index: number, rest: readonly ShellWord[], taint: (name: string) => void): boolean {
    const [name, list] = rest;
    if (name === undefined || name.dynamic || !NAME.test(name.text) || (list !== undefined && !(list.text === 'in' && reservedWordText(list)))) {
      return false;
    }
    taint(name.text);
    const values = list === undefined ? undefined : literalValues(rest.slice(2));
    this.open.push(values === undefined ? { part: 'for', opener: command } : { part: 'for', opener: command, loop: { name: name.text, values, header: index } });
    return true;
  }

  /** The innermost open part when it is one of `parts` and opened in the same shell as `command`. */
  private innermost(command: ShellCommand, parts: readonly Part[]): OpenPart | undefined {
    const current = this.open.at(-1);
    return current !== undefined && parts.includes(current.part) && current.opener.nesting === command.nesting && sameShell(current.opener, command) ? current : undefined;
  }
}

/**
 * The values a `for` header's words give, each word as written; undefined when one is only known when it runs, or
 * bash expands it further: an unquoted file name pattern or a leading `~`.
 */
function literalValues(words: readonly ShellWord[]): readonly string[] | undefined {
  const literal = words.every(
    (word) =>
      !word.dynamic &&
      word.parts !== undefined &&
      word.parts.every((part, at) => part.kind === 'text' && (part.quoted || !(PATTERN_TEXT.test(part.text) || (at === 0 && part.text.startsWith('~'))))),
  );
  return literal ? words.map((word) => word.text) : undefined;
}

/** The reserved word `word` is, when it is one {@link Compounds} reads, written unquoted. */
function reservedWord(word: ShellWord | undefined): string | undefined {
  return word !== undefined && RESERVED_WORDS.has(word.text) && reservedWordText(word) ? word.text : undefined;
}

/** `words` past the reserved words that start their command, as {@link Compounds} reads them. */
function withoutReservedWords(words: readonly ShellWord[]): readonly ShellWord[] {
  const first = words.findIndex((word) => reservedWord(word) === undefined);
  return first < 0 ? [] : words.slice(first);
}

/** True when `word` is static text with no quote or escape in it, as a bash reserved word must be. */
export function reservedWordText(word: ShellWord): boolean {
  return !word.dynamic && (word.parts ?? []).every((part) => part.kind === 'text' && !part.quoted);
}

/** The one value the statements binding a name give it: the only statement's, or the text all of them agree on. */
function agreedValue(values: readonly (readonly ValuePart[])[]): readonly ValuePart[] | undefined {
  const [first, ...rest] = values;
  if (rest.length === 0) {
    return first;
  }
  const texts = new Set(values.map(textOf));
  const [text] = texts;
  return text !== undefined && texts.size === 1 ? [{ kind: 'text', text }] : undefined;
}

/** A value's text, or undefined when it holds a variable, whose value may differ from statement to statement. */
function textOf(value: readonly ValuePart[]): string | undefined {
  let text = '';
  for (const part of value) {
    if (part.kind !== 'text') {
      return undefined;
    }
    text += part.text;
  }
  return text;
}

/** The program a command's words run: the first word that is not an assignment. */
function programOf(words: readonly ShellWord[]): ShellWord | undefined {
  return words.find((word) => !ASSIGNMENT_LIKE.test(word.text));
}

/** True when the program is plain variables (and text), known once the line's bindings resolve it. */
function programIsVariable(words: readonly ShellWord[]): boolean {
  const program = programOf(words);
  return program !== undefined && program.dynamic && program.parts !== undefined;
}

/**
 * True when a command whose program a variable names, with its variables resolved, can set variables unseen:
 * its program is still not known, it sets them as {@link setsVariablesUnseen} reads, or it is `export`, whose
 * arguments, all made by expansions, may set any name.
 */
function expandedSetsVariablesUnseen(words: readonly ShellWord[]): boolean {
  const program = programOf(words);
  return program === undefined || program.dynamic || program.text === 'export' || setsVariablesUnseen(words);
}

/** True for a command that can set a variable in a way the guard does not follow, or run code that can. */
function setsVariablesUnseen(words: readonly ShellWord[]): boolean {
  const program = programOf(words);
  return (program !== undefined && !program.dynamic && UNSAFE_KEYWORDS.has(program.text)) || setsNamesUnseen(words);
}

/**
 * The names a binding statement sets: a command of only `NAME=value` words with each name written unquoted,
 * or `export` followed by `NAME=value` words and bare names. Undefined for any other command, or one with a
 * redirection (a failed one stops `export`).
 */
function bindingStatement(words: readonly ShellWord[], redirected: boolean): readonly Binding[] | undefined {
  const [first, ...rest] = words;
  if (first === undefined || redirected) {
    return undefined;
  }
  const exported = !first.dynamic && first.text === 'export';
  const bindings: Binding[] = [];
  for (const word of exported ? rest : words) {
    const binding = exported ? exportedBinding(word) : plainBinding(word);
    if (binding !== undefined) {
      bindings.push(binding);
    } else if (!exported || word.dynamic || !NAME.test(word.text)) {
      return undefined;
    }
  }
  return bindings;
}

/** `NAME=value` as a shell assignment: the name and `=` unquoted at the word's start. */
export function plainBinding(word: ShellWord): Binding | undefined {
  const unquotedName = unquotedBindingName(word);
  return unquotedName === undefined ? undefined : valueBinding(word, unquotedName, false);
}

/** `NAME=value` as an `export` argument, where quotes around the name do not matter but variables must be quoted. */
export function exportedBinding(word: ShellWord): Binding | undefined {
  const name = SETS_NAME.exec(word.text)?.[1];
  return name === undefined ? undefined : valueBinding(word, name, true);
}

/**
 * The binding of `name` when the rest of the word is a value this module follows: unquoted text bash keeps as
 * written (no tilde past {@link startsAtHome}'s), quoted text, and plain variables, quoted where
 * `quotedVariables` asks. Undefined for any other value, or a name bash sets itself.
 */
function valueBinding(word: ShellWord, name: string, quotedVariables: boolean): Binding | undefined {
  const parts = word.parts === undefined ? undefined : dropText(word.parts, name.length + 1);
  if (parts === undefined || SHELL_NAMES.has(name) || SHELL_PREFIXES.test(name)) {
    return undefined;
  }
  // bash expands the `~` to what HOME holds, which it never splits, as it never splits a value.
  const home = startsAtHome(parts);
  const rest = home ? dropText(parts, 1) : parts;
  if (rest === undefined) {
    return undefined;
  }
  const value: ValuePart[] = home ? [{ kind: 'variable', name: 'HOME' }] : [];
  for (const part of rest) {
    if (part.kind === 'variable' && (part.quoted || !quotedVariables)) {
      value.push({ kind: 'variable', name: part.name });
    } else if (part.kind === 'text' && (part.quoted || UNQUOTED_VALUE.test(part.text))) {
      value.push({ kind: 'text', text: part.text });
    } else {
      return undefined;
    }
  }
  return { name, value };
}

/**
 * True when a value starts with the `~` bash expands to HOME: unquoted, and alone or before a `/`. A `~` before
 * anything else names a user's home (`~bob`) or a folder (`~+`, `~-`), which this module does not follow.
 */
function startsAtHome(parts: readonly WordPart[]): boolean {
  const [first] = parts;
  return first?.kind === 'text' && !first.quoted && (first.text.startsWith('~/') || (first.text === '~' && parts.length === 1));
}

/** `parts` without their first `count` characters of text; undefined when a variable comes first. */
function dropText(parts: readonly WordPart[], count: number): readonly WordPart[] | undefined {
  let left = count;
  const kept: WordPart[] = [];
  for (const part of parts) {
    if (left === 0) {
      kept.push(part);
    } else if (part.kind !== 'text') {
      return undefined;
    } else if (part.text.length <= left) {
      left -= part.text.length;
    } else {
      kept.push({ ...part, text: part.text.slice(left) });
      left = 0;
    }
  }
  return left === 0 ? kept : undefined;
}

/**
 * How a command hands over to the next one, read from its terminator without the parentheses of the `( )`
 * groups it closes or opens. A bare `)` gives no link, since what follows the group (a redirection holding a
 * substitution) is not read; `()` declares a function.
 */
function linkOf(terminator: string): Link {
  const bare = terminator.includes('()') ? terminator : terminator.replace(/[()]/g, '');
  const operator = bare.replace(/\n+$/, '');
  if (operator === '') {
    return bare === '' ? 'other' : 'sequence';
  }
  return OPERATOR_LINKS.get(operator) ?? 'other';
}

/** True when `command` runs in the shell `shell` runs in, or in a subshell started inside it. */
function runsInside(command: ShellCommand, shell: ShellCommand): boolean {
  return shell.subshells.every((id, at) => command.subshells[at] === id);
}

/** True when two commands run in the same bash shell: the same chain of subshells. */
function sameShell(a: ShellCommand | undefined, b: ShellCommand | undefined): boolean {
  return a !== undefined && b !== undefined && a.subshells.length === b.subshells.length && a.subshells.every((id, at) => id === b.subshells[at]);
}
