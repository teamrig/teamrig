import type { PermissionsAnswer } from '../../../plugin-api/index.ts';

/**
 * The prefix rules of a Codex CLI `.rules` file, in any spelling Starlark allows: the person's own files and Codex's
 * `default.rules` are not written by teamrig's one fixed grammar (permissions.ts), so doctor reads them here to see
 * which secret deny lines they hold, and the auto mode check which rules stop or prompt before teamrig (T6903).
 */

type Token =
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'name'; readonly value: string }
  | { readonly kind: 'mark'; readonly value: string };

const RULE_FUNCTION = 'prefix_rule';
const PATTERN_ARG = 'pattern';
const DECISION_ARG = 'decision';
/** Codex's decision when a rule names none (`execpolicy` `parser.rs`). */
const DEFAULT_DECISION = 'allow';
const FORBIDDEN = 'forbidden';
const WORD_SEPARATOR = ' ';
const OPENERS = new Set(['(', '[', '{']);
const CLOSERS = new Set([')', ']', '}']);
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', t: '\t', r: '\r', '0': '\0' };
const NAME_START = /[A-Za-z_]/;
const NAME_PART = /[A-Za-z0-9_]/;

/** The prefixes of a Starlark raw string, whose backslashes stay in its value. */
const RAW_PREFIXES = new Set(['r', 'R']);
const QUOTES = new Set(['"', "'"]);
const TRIPLE = 3;

/**
 * The Starlark string starting at `start` (its first quote), with where it ends; undefined when the text ends first,
 * or the line does in a string of one quote. Three quotes open a string that runs over lines to the same three; a raw
 * one keeps each backslash and the character after it, so `\"` still never ends it.
 */
function readString(text: string, start: number, raw: boolean): { readonly value: string; readonly end: number } | undefined {
  const quote = text[start] ?? '';
  const triple = text.startsWith(quote.repeat(TRIPLE), start);
  const closer = triple ? quote.repeat(TRIPLE) : quote;
  let value = '';
  let index = start + closer.length;
  while (index < text.length) {
    const char = text[index];
    if (text.startsWith(closer, index)) {
      return { value, end: index + closer.length };
    }
    if (char === '\n' && !triple) {
      return undefined;
    }
    if (char === '\\') {
      const next = text[index + 1];
      if (next === undefined) {
        return undefined;
      }
      value += raw ? `${char}${next}` : (ESCAPES[next] ?? next);
      index += 2;
      continue;
    }
    value += char;
    index += 1;
  }
  return undefined;
}

function tokenize(text: string): PermissionsAnswer<readonly Token[]> {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? '';
    if (/\s/.test(char)) {
      index += 1;
    } else if (char === '#') {
      const end = text.indexOf('\n', index);
      index = end === -1 ? text.length : end;
    } else if (QUOTES.has(char) || (RAW_PREFIXES.has(char) && QUOTES.has(text[index + 1] ?? ''))) {
      const raw = RAW_PREFIXES.has(char);
      const read = readString(text, raw ? index + 1 : index, raw);
      if (read === undefined) {
        // The text is never quoted: a hand edit can hold a credential.
        return { ok: false, problem: 'it holds a string that never ends, so Codex CLI would drop every rules file' };
      }
      tokens.push({ kind: 'string', value: read.value });
      index = read.end;
    } else if (NAME_START.test(char)) {
      let end = index + 1;
      while (end < text.length && NAME_PART.test(text[end] ?? '')) end += 1;
      tokens.push({ kind: 'name', value: text.slice(index, end) });
      index = end;
    } else {
      tokens.push({ kind: 'mark', value: char });
      index += 1;
    }
  }
  return { ok: true, value: tokens };
}

/** The index past the bracket that closes the one at `open`; undefined when none does. */
function closing(tokens: readonly Token[], open: number): number | undefined {
  let depth = 0;
  for (let index = open; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind !== 'mark') continue;
    if (OPENERS.has(token.value)) depth += 1;
    if (CLOSERS.has(token.value)) depth -= 1;
    if (depth === 0) return index + 1;
  }
  return undefined;
}

/** The call's arguments, split at the commas outside any bracket, each as its tokens. */
function argumentsOf(tokens: readonly Token[]): Token[][] {
  const args: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'mark' && OPENERS.has(token.value)) depth += 1;
    if (token.kind === 'mark' && CLOSERS.has(token.value)) depth -= 1;
    if (depth === 0 && token.kind === 'mark' && token.value === ',') {
      args.push([]);
      continue;
    }
    args.at(-1)?.push(token);
  }
  return args.filter((arg) => arg.length > 0);
}

/** The keyword argument's value tokens, when the argument is `name = value`. */
function keywordValue(arg: readonly Token[], name: string): readonly Token[] | undefined {
  const [key, equals, ...value] = arg;
  return key?.kind === 'name' && key.value === name && equals?.kind === 'mark' && equals.value === '=' ? value : undefined;
}

/** The items of a bracketed list, `[a, b]` with an optional trailing comma, each as its tokens; undefined for any other value. */
function listItems(value: readonly Token[]): Token[][] | undefined {
  const first = value[0];
  const last = value.at(-1);
  if (first?.kind !== 'mark' || first.value !== '[' || last?.kind !== 'mark' || last.value !== ']') {
    return undefined;
  }
  return argumentsOf(value.slice(1, -1));
}

/** The words of a list of plain strings, `["a", "b"]`; undefined for any other value or an empty list. */
function plainWords(value: readonly Token[]): readonly string[] | undefined {
  const items = listItems(value);
  if (items === undefined) {
    return undefined;
  }
  const words: string[] = [];
  for (const [word, ...rest] of items) {
    if (word?.kind !== 'string' || rest.length > 0) {
      return undefined;
    }
    words.push(word.value);
  }
  return words.length === 0 ? undefined : words;
}

/**
 * A pattern's tokens: each a plain string, one alternative, or a list of strings, any of which matches that word
 * (`execpolicy` `parser.rs` `PatternToken`); undefined for any other value.
 */
function patternTokens(value: readonly Token[]): readonly (readonly string[])[] | undefined {
  const items = listItems(value);
  if (items === undefined || items.length === 0) {
    return undefined;
  }
  const pattern: (readonly string[])[] = [];
  for (const item of items) {
    const [word, ...rest] = item;
    const alternatives = word?.kind === 'string' && rest.length === 0 ? [word.value] : plainWords(item);
    if (alternatives === undefined) {
      return undefined;
    }
    pattern.push(alternatives);
  }
  return pattern;
}

/** One `prefix_rule` call of a `.rules` file: its pattern, each word's alternatives, and its decision. */
export interface PrefixRule {
  readonly pattern: readonly (readonly string[])[];
  readonly decision: string;
}

/** The rule a call's arguments make, when its pattern is a list Codex reads. */
function prefixRule(args: readonly (readonly Token[])[]): PrefixRule | undefined {
  let pattern: readonly (readonly string[])[] | undefined;
  let decision = DEFAULT_DECISION;
  for (const arg of args) {
    const value = keywordValue(arg, PATTERN_ARG);
    if (value !== undefined) {
      pattern = patternTokens(value);
    }
    const [word, ...rest] = keywordValue(arg, DECISION_ARG) ?? [];
    if (word?.kind === 'string' && rest.length === 0) {
      decision = word.value;
    }
  }
  return pattern === undefined ? undefined : { pattern, decision };
}

/** The prefix rules of a `.rules` file's text, in their order; a rule whose pattern Codex would not read is passed over. */
export function prefixRules(text: string): PermissionsAnswer<readonly PrefixRule[]> {
  const tokenized = tokenize(text);
  if (!tokenized.ok) {
    return tokenized;
  }
  const tokens = tokenized.value;
  const rules: PrefixRule[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    const next = tokens[index + 1];
    if (token?.kind === 'name' && token.value === RULE_FUNCTION && next?.kind === 'mark' && next.value === '(') {
      const end = closing(tokens, index + 1);
      if (end === undefined) {
        return { ok: false, problem: `a ${RULE_FUNCTION} call is never closed, so Codex CLI would drop every rules file` };
      }
      const rule = prefixRule(argumentsOf(tokens.slice(index + 2, end - 1)));
      if (rule !== undefined) rules.push(rule);
      index = end;
      continue;
    }
    index += 1;
  }
  return { ok: true, value: rules };
}

/**
 * The forbidden plain prefix rules of a `.rules` file's text, each as its words joined by one space, in their order. A
 * rule with alternatives holds no single line, so it is passed over, never guessed at.
 */
export function forbiddenPrefixRules(text: string): PermissionsAnswer<readonly string[]> {
  const rules = prefixRules(text);
  if (!rules.ok) {
    return rules;
  }
  return {
    ok: true,
    value: rules.value.flatMap(({ pattern, decision }) => {
      const words = pattern.map((alternatives) => (alternatives.length === 1 ? alternatives[0] : undefined));
      return decision === FORBIDDEN && words.every((word): word is string => word !== undefined) ? [words.join(WORD_SEPARATOR)] : [];
    }),
  };
}
