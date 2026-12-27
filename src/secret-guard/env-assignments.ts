import { isIdentifierName } from '../core/secret-patterns.ts';
import { isPlaceholderValue, type SecretShapeHit } from '../core/secret-shapes.ts';
import type { SecretNames } from './names.ts';

/**
 * `NAME=value` as an environment dump, a `.env` file or `docker inspect` prints it: an upper-case name with no space
 * around `=`. Source code writes `token = x` or `token: string`, so a Read or Grep of code passes. The value stops at
 * a space, a quote or a shell operator, save a URL's `&`, which joins its parameters; a quoted value is the
 * quoted-literal shape's.
 */
const ASSIGNMENT = /(?<![\w$])([A-Z][A-Z0-9_]*)=(<[^\s<>"'`;,&|()]*>[^\s"'`;,&|()<>]*|[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'`;,|()<>]+|[^\s"'`;,&|()<>]+)/g;
/**
 * `NAME: value` as a YAML or JSON map writes a variable (a Kubernetes secret's `stringData`, a compose file's
 * `environment`, an env map in JSON): the same upper-case name, bare or quoted, right before a colon and a space, then
 * a quoted or a bare value; a quoted name may have no space after its colon, as compact JSON writes it
 * (`{"API_KEY":"..."}`, T2957 N2). No space before the colon, as a map writes it, so code's `x ? SECRET_KEY : y` is no
 * key. A bare value here stops where a flow map or code goes on, past a `${NAME}` or an angle placeholder it opens with;
 * one opening with `(`, `)`, `;` or `<`, which a flow map's never holds, matches empty, so a block map's still counts
 * (T2957 F1b). A block map's value is read again from the line, as `blockValue` says.
 */
const MAPPING =
  /(?<![\w$])(["']?)([A-Z][A-Z0-9_]*)\1:(?:[ \t]+|(?<=["']:))(?:"([^"\r\n]*)"|'([^'\r\n]*)'|(\$\{[^\s{}]*\}[^\s"'`#,;{}[\]()<>]*|<[^\s<>"'`]*>[^\s"'`#,;{}[\]()<>]*|[^\s"'`#,;{}[\]()<>]+|(?=[();<])))/g;
/** What a flow map's key follows on its line (`{API_KEY: v, PORT: 80}`): its opening brace or the comma before it. */
const FLOW_OPENER = /[{,]/;
/** The blank space a key may follow on its line. */
const BLANK = /[ \t]/;
/** A quote that opens a string literal in code, as a YAML line written in a test fixture or a template sits in one. */
const STRING_QUOTE = /["'`]/;
/** A line's end. */
const LINE_END = /[\r\n]/;
/** A YAML comment after a value: `#` after a blank; a `#` inside a value has none before it. */
const COMMENT = /[ \t]#/;
/** The blanks between a block value's words. */
const WORD_GAP = /\s+/;
/**
 * A word of prose, as it comes right before a key on its line with spaces between (`verdict PASS: T4182 at <sha>`): a
 * key there is a word of a sentence, not a block map's. An output's own prefix is no such word: a line number and a
 * tab (`cat -n`), or a file and line number ending in `:` (grep), so a key after one is still a block map's (T7305).
 * The word may open with a diff's `+` or `-`, then quotes, backticks, parens or brackets, as a fixture, a doc comment
 * or a diff line quotes prose; a bare `+` or `-` (a diff line or a YAML list item) holds no letter, so a key after one
 * keeps its block map's reading (T7520). `CLAUSE_WORD` takes the same opening.
 * Matched against the one word `followsProse` cuts out, never against the line, so a long line costs no backtracking.
 */
const PROSE_WORD = /^[+-]?[("'`[]*[A-Za-z][\w'.)-]*$/;
/**
 * A word of prose that ends a clause before the key (`the card: PASS: ...`, `verdict, PASS: ...`): letters, then one
 * `:` or `,`. No dot, so a file name grep prints before a line (`values.yaml:`) is still an output's own prefix, and a
 * key after it keeps its block map's reading.
 */
const CLAUSE_WORD = /^[+-]?[("'`[]*[A-Za-z][\w')-]*[:,]$/;
/**
 * A number in prose (`check 3`, `#3`, `round (2)`), read as prose only right after a word of prose. One that opens its
 * line is an output's line number, and one ending in `:` is a tool's place in a file, so a key after either keeps its
 * block map's reading (T7759). A range or a date (`rows 1-8`, `12-25`) is one number (T7799).
 */
const PROSE_NUMBER = /^[(#]*\d+(?:[./-]\d+)*[).]*$/;
/** A keyword right before a declared name in code, grep's file and line number glued on or not (`39:const`): the name's colon opens its type (T7799). */
const DECLARATION_WORD = /^(?:\S*:)?(?:const|let|var|readonly|static)$/;
/** The space between a word of prose and the key after it. */
const SPACE = ' ';
/** The punctuation that ends a sentence or a clause after a word, which is not part of the value before it. */
const SENTENCE_END = /[.:!?]/;
/** What follows a quote that closes a run in prose, as compact JSON's `","` shows; one inside a word (`T7289's`) ends nothing. */
const AFTER_CLOSING_QUOTE = /^[\s,;:.)\]}]?$/;
/** The marks a sentence or code puts right after a run, no part of a value in it. */
const RUN_CLOSE = /[.,:;!?"'`()[\]{}<>\\]/;
/** What joins the pieces of a run in prose or code: `teamrig#4011`, `T4182(T7294)`, `[text](link)`, `Readonly<Record`. */
const RUN_JOINT = /["'`#,;{}[\]()<>._/:@=|\\-]+/;
/**
 * A piece of prose: a word, a word with a vowel and digits after it (`Section2`), one letter or capitals and digits
 * (`p0`, `T4182`), a number with at most a unit's letter (`24h`), or a `$`.
 */
const PROSE_PIECE = /^(?:\$?|[A-Z]?[a-z]+|[a-z]\d+|(?=.*[aeiouy])[A-Z]?[a-z]{2,}\d+|[A-Z]+\d*|\d+[a-z]?)$/;
/** A commit's page, its full id public as the page is: a changelog links one after each line. */
const COMMIT_PATH = /\/commit\/[0-9a-f]{40}(?![\w-])/g;
/** A short commit id, as a sentence names one. */
const SHORT_COMMIT = /^[0-9a-f]{7,12}$/;
/** A capitalised word, `#` and digits: a common password's shape, which an issue's reference (`teamrig#4011`) rarely has. */
const WORD_HASH_NUMBER = /^[A-Z][a-z]+#\d+$/;
/** How a regex literal in code ends after its last word: an optional `$`, the closing `/`, its flags, a method's name. */
const REGEX_CLOSE = /\$?(?<!\\)\/[dgimsuvy]*(?:\.[a-z][A-Za-z]*)?$/;
/** What code puts right after a regex literal: the end of a call, a member, a list or a statement, or a method's `(`. */
const AFTER_REGEX = /[),;(\]}\r\n]/;
/** What comes right before a regex literal's opening `/` in code; a path's inner `/` and a comment's follow neither. */
const BEFORE_REGEX = /[\s(=,:[!&|?;{]/;
/**
 * A whole value that only refers to one filled in later: a CI workflow expression (`${{ secrets.CI_TOKEN }}`), a
 * Kubernetes `$(OTHER_VAR)` or a shell's `$(command)`. Anything glued on after it is still a value.
 */
const REFERENCE = /^\$(?:\{\{[^}]*\}\}|\([^()]*\))$/;
/**
 * A member of an object literal or a type, as code writes one under a capitalised key (`config.apiKey,`,
 * `fs.readFileSync(path),`, `readonly string[];`, `string | undefined;`): a name or a member chain, then a call, array
 * brackets or more words, closed by the `,` or `;` that ends a member. A block YAML value has no such close.
 */
const CODE_MEMBER = /^(?:readonly[ \t]+)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(\(.*\)|(?:\[\])*|[ \t].*)[,;]$/;
/**
 * A constant's one-word name (`TOKEN`), as a member of an object literal passes one on: capitals only, short, and with
 * a vowel (`isConstantName`), so a random run of capitals is still a value.
 */
const CONSTANT_NAME = /^[A-Z]{2,14}$/;
/**
 * A CI workflow expression a console cut at its line's end (`${{ secrets.CI_TOKEN`), its close on the next line. Only
 * one that names a member of a context and holds nothing else, each part of the name a word, capitals or a number, so an
 * expression with a literal or a token-shaped part is a value. No part can match two of the choices, a lone capital
 * included, so a long run of them is read once and not once per way to split it.
 */
const CUT_REFERENCE = /^\$\{\{[ \t]*[a-z]+\.(?:[A-Z]?[a-z]+|[A-Z]+\d*|\d+)?(?:[._](?:[A-Z]?[a-z]+|[A-Z]+\d*|\d+)?)*[ \t]*\}?$/;
/** A quoted value with a space in it: a message, a sentence or an expression, never a key. */
const SPACED = /\s/;
/** A name or a member chain in code (`config.apiKey`, `fs.readFileSync`), as code puts one after a capitalised key. */
const CODE_CHAIN = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
/** A YAML block scalar's marker (`|`, `>-`): the value opens on the lines below, so the line holds none. */
const BLOCK_SCALAR = /^[|>][-+\d]*$/;
/**
 * The one placeholder a whole value may be: a printf conversion (`%s`, `%-10s`), `$NAME`, `${NAME}` or an angle
 * placeholder. Exact, so anything glued on (`%sAKIA...`, `$X-secret`, `<x>sk-...`) is still a value. `${NAME:-default}`
 * is not one: a default is a value.
 */
const EXACT_PLACEHOLDER = /^(?:%[-+ #0]*\d*[sdqvx]|\$[A-Za-z_]\w*|\$\{[A-Za-z_]\w*\}|<[^\s<>]*>)$/;
/** A value that opens like a placeholder, so only an exact one passes. */
const PLACEHOLDER_OPENING = /^[%$<]/;
/**
 * Line breaks or tabs written as escapes: one or more backslashes, then `n`, `r` or `t`, as many in a row as there are
 * (`\r\n`). A printf format, a string in code or JSON-escaped output writes them so (`\n`, or `\\n` in a file's own
 * text), and they end a value as the blank they stand for does. The whole run is one end, so a name right after it
 * is read as the start of its own assignment.
 */
const TEXT_ESCAPE = /(?:\\+[nrt])+/;
/** A URL's userinfo, path, query and fragment, the parts that can carry a secret; the scheme and the host never do. */
const URL_PARTS = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:([^/?#]*)@)?[^/?#]*([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/;
/** A path segment shaped like a token, as a webhook URL carries its secret: 16 or more word characters, a letter and a digit among them. */
const TOKEN_SEGMENT = /^(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{16,}$/;
/** A number: a limit, a port or a count (`TOKEN_LIMIT=200000`). */
const NUMBER = /^\d+(?:\.\d+)?$/;
/** A path to the secret, not the secret: `KEY_FILE=/a/b.pem`, `C:\k.pem`, `~/.ssh/id`, `./key`. */
const PATH = /^(?:[A-Za-z]:)?[\\/~.]/;
/**
 * One plain word, lower-case or with one leading capital: a mode, a kind or a role (`AUTH_MODE=oauth`,
 * `TOKEN_TYPE=bearer`, a role setting holding `Viewer`). The capital adds one bit to a word that already passed, so a
 * guessable word stays as weak as before (T2399: a Title-case role in a pod env listing filed a rotate task).
 */
const PLAIN_WORD = /^[A-Z]?[a-z]+$/;
/** Git's own variable for a setting's name; the setting's value sits in `GIT_CONFIG_VALUE_<n>`. */
const GIT_CONFIG_KEY = /^GIT_CONFIG_KEY_\d+$/;
/** A section and a dot, which git requires of every setting's name (`core.hooksPath`). */
const GIT_SETTING = /^[A-Za-z][A-Za-z0-9-]*\./;
/**
 * A function's name: camelCase or PascalCase words of letters, each with a vowel (`buildSessionHelper`). An env dump, a
 * `.env` file or `docker inspect` never prints `NAME=value(`, so such a name right before `(` is a call in code or
 * notes (T1924: `TOKEN=makeToken(` in a handover). A token-shaped run (`Qx7mRt`, `RtwLpwZn`) has a digit or a hump
 * with no vowel, so it stays a hit before `(` too.
 */
const CALLEE = /^(?:[a-z]+|[A-Z][a-z]+)(?:[A-Z][a-z]+)*$/;
const CALLEE_HUMP = /[A-Z]?[a-z]+/g;
const VOWEL = /[aeiouy]/;

/** A hit with where its assignment starts in the text, so the two forms come out in the order found. */
interface PlacedHit {
  readonly at: number;
  readonly hit: SecretShapeHit;
}

function secretHit(value: string): SecretShapeHit {
  return { id: 'env-assignment', description: 'value of a secret variable', value };
}

/** True when `value`, followed in the text by `next`, is the name of a function the text calls. */
function isCall(value: string, next: string | undefined): boolean {
  return next === '(' && isWordsName(value);
}

/** True when `value` is camelCase or PascalCase words, each with a vowel (`apiKey`, `SecretShapeHit`): code's name, not a token. */
function isWordsName(value: string): boolean {
  return CALLEE.test(value) && Array.from(value.matchAll(CALLEE_HUMP), ([hump]) => hump).every((hump) => VOWEL.test(hump));
}

/**
 * True when a map's bare `value`, followed in the text by `next`, is code: a member chain it calls (`fs.readFileSync(`),
 * or one of words names (`config.apiKey`, a type). A YAML or JSON value runs to its line's end, never into `(`.
 */
function isCodeName(value: string, next: string | undefined): boolean {
  return CODE_CHAIN.test(value) && (next === '(' || value.split('.').every(isWordsName));
}

/**
 * The value a map's key at `at` in `text` holds, its match ending at `end`, or none when it holds no value: a quoted
 * one but for a sentence, a flow map's bare one up to where the map goes on but for code, a key's in prose the same
 * less the punctuation that ends a sentence, a block map's as `blockValue` reads it. A block map's reading of a key in
 * prose would take the rest of the sentence as one value (T7305: a verdict line read as a password); a secret written
 * after such a key is still the word after it, so it is still found. A key inside a regex literal is read as in prose,
 * up to where the literal closes (T7776).
 */
function mappedValue(text: string, at: number, end: number, quoted: string | undefined, bare: string | undefined): string | undefined {
  if (quoted !== undefined) return quoted === '' || SPACED.test(quoted) ? undefined : quoted;
  if (bare === undefined) return undefined;
  const start = end - bare.length;
  if (opensFlowMap(text, at)) return wordValue(bare, text[end]);
  const close = regexCloseIn(text, at, start, bare);
  if (close === undefined && !followsProse(text, at)) return blockValue(text, start, stringQuoteBefore(text, at));
  const run = close === undefined ? proseRun(text, start) : '';
  if (run.length > bare.length && !isProseRun(run)) return run;
  let wordEnd = close ?? bare.length;
  while (wordEnd > 0 && SENTENCE_END.test(bare.charAt(wordEnd - 1))) wordEnd -= 1;
  return wordValue(bare.slice(0, wordEnd), text[start + wordEnd]);
}

/**
 * Where in the `bare` value from `start` in `text` a regex literal closes, or none when it does not (T7776: a spec's
 * pattern read as a password). The literal must open before the key at `at` on the same line and code must follow it,
 * so a password that only ends like one stays whole. What comes before the close is still judged as a value.
 */
function regexCloseIn(text: string, at: number, start: number, bare: string): number | undefined {
  const close = REGEX_CLOSE.exec(bare);
  if (close === null || !AFTER_REGEX.test(text[start + bare.length] ?? '\n')) return undefined;
  let open = at - 1;
  while (open >= 0 && !LINE_END.test(text.charAt(open)) && (text.charAt(open) !== '/' || text.charAt(open - 1) === '\\')) open -= 1;
  if (text.charAt(open) !== '/') return undefined;
  return open === 0 || BEFORE_REGEX.test(text.charAt(open - 1)) ? close.index : undefined;
}

/**
 * The run from `start` in `text` up to where `endsRun` says, less the marks after it. A password may hold a mark a bare
 * value stops at (`#`, `,`, `(`), so the piece before it alone may look plain while the whole is a secret (T7799).
 */
function proseRun(text: string, start: number): string {
  let end = start;
  while (end < text.length && !endsRun(text, end)) end += 1;
  while (end > start && RUN_CLOSE.test(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
}

/** True when a run in prose ends at `at` in `text`: a blank, or a quote that closes there. */
function endsRun(text: string, at: number): boolean {
  const char = text.charAt(at);
  return WORD_GAP.test(char) || (STRING_QUOTE.test(char) && AFTER_CLOSING_QUOTE.test(text.charAt(at + 1)));
}

/** True when each piece of `run` between its joints is prose or code's name, so the run as a whole is no password. */
function isProseRun(run: string): boolean {
  if (WORD_HASH_NUMBER.test(run)) return false;
  return run.replace(COMMIT_PATH, '').split(RUN_JOINT).every((piece) => PROSE_PIECE.test(piece) || SHORT_COMMIT.test(piece) || isWordsName(piece));
}

/** A bare `value` read as one word, followed in the text by `next`: none when empty, a block scalar's marker or code. */
function wordValue(value: string, next: string | undefined): string | undefined {
  return value === '' || BLOCK_SCALAR.test(value) || isCodeName(value, next) ? undefined : value;
}

/**
 * True when a word of prose and spaces come right before the key at `at` in `text` on its line, as `PROSE_WORD` says,
 * or a declaration's keyword does. Parens that open right before the key are the sentence's own (T7799).
 */
function followsProse(text: string, at: number): boolean {
  let opening = at;
  while (text.charAt(opening - 1) === '(') opening -= 1;
  const { word, start } = wordBefore(text, opening);
  if (PROSE_NUMBER.test(word)) return isBeforeNumber(wordBefore(text, start).word);
  return PROSE_WORD.test(word) || CLAUSE_WORD.test(word) || DECLARATION_WORD.test(word);
}

/** True when `word`, right before a number, makes it prose: a word, or one a comma ends. One ending in `:` is an output's prefix. */
function isBeforeNumber(word: string): boolean {
  return PROSE_WORD.test(word) || (word.endsWith(',') && CLAUSE_WORD.test(word));
}

/** The word that ends before `at` in `text` with only spaces between, and where it starts; empty when no space is there. */
function wordBefore(text: string, at: number): { readonly word: string; readonly start: number } {
  let end = at;
  while (end > 0 && text.charAt(end - 1) === SPACE) end -= 1;
  if (end === at) return { word: '', start: at };
  let start = end;
  while (start > 0 && !WORD_GAP.test(text.charAt(start - 1))) start -= 1;
  return { word: text.slice(start, end), start };
}

/** True when the key at `at` in `text` opens a flow map: a `{` or a `,` comes right before it on its line. */
function opensFlowMap(text: string, at: number): boolean {
  let before = at - 1;
  while (before >= 0 && BLANK.test(text.charAt(before))) before -= 1;
  return before >= 0 && FLOW_OPENER.test(text.charAt(before));
}

/**
 * The quote that opens a string literal right before the key at `at` in `text`, blanks between, or none: a YAML line
 * written inside a string in code (a test fixture's `'  TOKEN: ...',`). Its block value ends where that string does,
 * so the literal's closing quote and what code puts after it are no part of the value (T7412).
 */
function stringQuoteBefore(text: string, at: number): string | undefined {
  let before = at - 1;
  while (before >= 0 && BLANK.test(text.charAt(before))) before -= 1;
  const quote = text.charAt(before);
  return before >= 0 && STRING_QUOTE.test(quote) ? quote : undefined;
}

/**
 * True when a block map's `line` value is a member of an object literal or a type in code, not a value: a call, or a
 * chain of words names or of an identifier's name (`process.env.SECRET_KEY`). A token-shaped chain stays a value.
 */
function isCodeMember(line: string): boolean {
  const member = CODE_MEMBER.exec(line);
  if (member === null) return false;
  const [, chain = '', rest = ''] = member;
  return rest.startsWith('(') || isIdentifierName(chain) || (rest === '' && isConstantName(chain)) || chain.split('.').every(isWordsName);
}

/** True when `value` is a constant's one-word name (`TOKEN`), as `CONSTANT_NAME` says. */
function isConstantName(value: string): boolean {
  return CONSTANT_NAME.test(value) && VOWEL.test(value.toLowerCase());
}

/**
 * A block map's value, from `start` in `text`: none for a block scalar's marker, a reference, a member of code or a
 * sentence, else the rest of the line, with no comment. YAML keeps `#`, `,`, `(`, `[`, `{`, `;`, `<`, `>` and blanks
 * inside a block value, so a generated password holding one is a value to the line's end, never cut where a flow map's
 * or a word would be (T2957 N1, F1). A line inside a string in code, opened by `quote`, ends where that string closes.
 */
function blockValue(text: string, start: number, quote: string | undefined): string | undefined {
  const rest = text.slice(start);
  const lineEnd = rest.search(LINE_END);
  const wholeLine = lineEnd < 0 ? rest : rest.slice(0, lineEnd);
  const close = quote === undefined ? -1 : wholeLine.indexOf(quote);
  const line = close < 0 ? wholeLine : wholeLine.slice(0, close);
  const comment = line.search(COMMENT);
  const value = (comment < 0 ? line : line.slice(0, comment)).trim();
  if (value === '' || BLOCK_SCALAR.test(value) || isReference(value) || isCodeMember(value) || isSentence(value)) return undefined;
  return value;
}

/** True when a block `value` only refers to one filled in later, whole (`REFERENCE`) or cut at its line's end (`CUT_REFERENCE`). */
function isReference(value: string): boolean {
  return REFERENCE.test(value) || CUT_REFERENCE.test(value);
}

/**
 * True when a block value of several words is a sentence (`token expired`): each word plain, as one plain word passes
 * alone. One word that is not plain (`Xk9#mQ2 vR7pL4zT8wN3`) makes the whole line a value.
 */
function isSentence(value: string): boolean {
  const words = value.split(WORD_GAP);
  return words.length > 1 && words.every(isPlainValue);
}

/**
 * The output-only shape of T1369 R7: the value of a secret variable, the name judged by the team's `SecretNames`.
 * Output is not prose, so the unquoted form is in here; prompts and notes stay without it.
 */
export class EnvAssignments {
  private readonly names: SecretNames;

  constructor(names: SecretNames) {
    this.names = names;
  }

  /**
   * Every secret variable's value in `text`, `NAME=value` or a map's `NAME: value`, in the order found; a value that
   * only names or points to one passes.
   */
  hitsIn(text: string): SecretShapeHit[] {
    return [...this.assignedIn(text), ...this.mappedIn(text)].sort((a, b) => a.at - b.at).map(({ hit }) => hit);
  }

  /** The secret values `NAME=value` assigns in `text`, each with where its assignment starts. */
  private assignedIn(text: string): PlacedHit[] {
    const found: PlacedHit[] = [];
    for (const match of text.matchAll(ASSIGNMENT)) {
      const [whole, name = '', value = ''] = match;
      const escape = TEXT_ESCAPE.exec(value);
      // A printf format or a string in code runs its lines together with an escape: when what comes before it holds no
      // secret (a placeholder, a plain word), the value ends there and what follows is scanned again as text, so a real
      // secret after it is still found. One that holds a secret stays a hit as a whole, never cut short of its end.
      if (escape !== null && !this.holdsSecret(name, value.slice(0, escape.index))) {
        const rest = value.slice(escape.index + escape[0].length);
        found.push(...this.assignedIn(rest).map(({ hit }) => ({ at: match.index, hit })));
        continue;
      }
      if (this.isSecretValue(name, value, text[match.index + whole.length])) found.push({ at: match.index, hit: secretHit(value) });
    }
    return found;
  }

  /** The secret values a YAML or JSON map's `NAME: value` holds in `text`, each with where its key starts. */
  private mappedIn(text: string): PlacedHit[] {
    const found: PlacedHit[] = [];
    for (const match of text.matchAll(MAPPING)) {
      const [whole, , name = '', double, single, bare] = match;
      const end = match.index + whole.length;
      const value = mappedValue(text, match.index, end, double ?? single, bare);
      if (value === undefined) continue;
      const next = text[end - (bare ?? '').length + value.length];
      if (this.isSecretValue(name, value, next)) found.push({ at: match.index, hit: secretHit(value) });
    }
    return found;
  }

  /** True when `value`, assigned to `name` and followed in the text by `next`, is a secret variable's value. */
  private isSecretValue(name: string, value: string, next: string | undefined): boolean {
    return this.names.secret(name) && this.holdsSecret(name, value) && !isCall(value, next);
  }

  /**
   * True when `value`, assigned to `name`, holds a secret. A URL is judged by the parts that carry one (T1549): its login
   * and password, a query or fragment parameter with a secret name, a token-shaped path segment. A connection string
   * without them, its credential a file on disk, is plain; one with them is a hit as a whole. A git setting's name is
   * plain, but only past the URL test: `url.<base>.insteadOf` holds a URL, whose login can be a token (T2001).
   */
  private holdsSecret(name: string, value: string): boolean {
    const url = URL_PARTS.exec(value);
    if (url === null) return !isPlainValue(value) && !isGitSetting(name, value);
    const [, userinfo = '', path = '', query = '', fragment = ''] = url;
    const [login = '', ...password] = userinfo.split(':');
    const parts = [
      login,
      password.join(':'),
      ...path.split('/').filter((segment) => TOKEN_SEGMENT.test(segment)),
      ...secretParamValues(`${query}&${fragment}`, (name) => this.names.secret(name)),
    ];
    return parts.some((part) => !isPlainValue(part));
  }
}

/** The values of the `&`-joined `name=value` parameters in `params` whose name `secret` takes for a secret one. */
function secretParamValues(params: string, secret: (name: string) => boolean): string[] {
  return params.split('&').flatMap((param) => {
    const equals = param.indexOf('=');
    return equals > 0 && secret(param.slice(0, equals)) ? [param.slice(equals + 1)] : [];
  });
}

/** True when `value` is the name of a git setting, assigned to git's own variable for one. */
function isGitSetting(name: string, value: string): boolean {
  return GIT_CONFIG_KEY.test(name) && GIT_SETTING.test(value);
}

/**
 * One parameter expansion that edits a variable's value, as a script trims or measures a secret it already holds:
 * `${#NAME}`, or `${NAME` then an operator (`//`, `/#`, `/%`, `/`, `##`, `#`, `%%`, `%`, `^^`, `^`) and
 * its operand, then `}`. `${NAME:-default}` is not one: a default is a value. A `,` ends a value (`ASSIGNMENT`), so
 * the lower-case operators never reach here.
 */
const EDITED_EXPANSION = /^\$\{(?:#[A-Za-z_]\w*|[A-Za-z_]\w*(\/[#%/]?|##?|%%?|\^\^?)([^{}]*))\}$/;
/** A bracket expression of a pattern, its contents captured: `[[:space:]]`, `[^a-z0-9-]`. */
const BRACKET = /\[((?:\[:[a-z]+:\]|[^\]])*)\]/g;
/** What a bracket's contents hold that only says which characters match: a POSIX class, a leading `!` or `^`, a range. */
const BRACKET_SYNTAX = /\[:[a-z]+:\]|^[!^]|[^-]-[^-]/g;
/** A glob character of a pattern, which splits it into pieces. */
const GLOB_CHAR = /[*?]/;
/** An operand piece too short or too plain to hold a secret: punctuation, or at most three characters. */
const SHORT_PIECE = /^(?:[^A-Za-z0-9]*|.{1,3})$/;
/** The most letters and digits all the pieces of one expansion may hold together, so a key split into short pieces is found. */
const MAX_OPERAND_ALNUM = 8;

/** True when an operand piece of an edited expansion holds no secret: empty, short, punctuation or a plain value. */
function isPlainPiece(piece: string): boolean {
  return SHORT_PIECE.test(piece) || isPlainValue(piece);
}

/**
 * True when `value` is one edited parameter expansion (`EDITED_EXPANSION`) whose operand holds no secret: a pattern's
 * pieces between its glob characters and brackets, what each bracket holds past its class, negation and range syntax,
 * and a replacement after the first `/` of a `/` operator, are each plain, with few letters and digits in all (#2591).
 */
function isEditedExpansion(value: string): boolean {
  const match = EDITED_EXPANSION.exec(value);
  if (match === null) return false;
  const [, operator = '', operand = ''] = match;
  const slash = operator.startsWith('/') ? operand.indexOf('/') : -1;
  const pattern = slash < 0 ? operand : operand.slice(0, slash);
  const replacement = slash < 0 ? '' : operand.slice(slash + 1);
  const brackets = Array.from(pattern.matchAll(BRACKET), ([, inner = '']) => inner.replace(BRACKET_SYNTAX, ''));
  const pieces = [...pattern.replace(BRACKET, '*').split(GLOB_CHAR), ...brackets, replacement];
  const alnum = pieces.join('').replace(/[^A-Za-z0-9]/g, '').length;
  return alnum <= MAX_OPERAND_ALNUM && pieces.every(isPlainPiece);
}

/** True when an assigned `value` is not a secret: a placeholder, a name, a number, a path or a plain word. */
function isPlainValue(value: string): boolean {
  if (isEditedExpansion(value)) return true;
  // `$` alone is what stops at a `$(command)`; any longer value opening with a placeholder must be exactly one.
  if (value !== '$' && PLACEHOLDER_OPENING.test(value)) return EXACT_PLACEHOLDER.test(value);
  return isPlaceholderValue(value) || isIdentifierName(value) || NUMBER.test(value) || PATH.test(value) || PLAIN_WORD.test(value);
}
