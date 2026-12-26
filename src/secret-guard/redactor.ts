import { isRecord, type JsonRecord } from '../core/guards.ts';
import type { SecretShapeHit } from '../core/secret-shapes.ts';
import type { ToolAnswer } from '../ports/host/index.ts';

/** Finds the secrets a text holds: R11's `SecretShapes`, the output-only `EnvAssignments`. */
export interface SecretFinder {
  hitsIn(text: string): readonly SecretShapeHit[];
}

/** A tool's result with its secrets replaced: the kinds found, never the values. */
export interface Redaction {
  /** The result in its own shape, every key, item and non-string value kept; the same value when nothing was found. */
  readonly response: ToolAnswer;
  /** The description of each kind of secret found, once each, in the order found; empty when none. */
  readonly classes: readonly string[];
  /**
   * The accounts each kind's secrets belong to, by the kind's description (`login app at github.com`): once each, at
   * most `MAX_ACCOUNTS`, in the order found; a kind with none is absent. A value found by several shapes names its
   * account under the kind it was kept as.
   */
  readonly accounts: ReadonlyMap<string, readonly string[]>;
  /** True when the result held more text than the cap: the rest was not scanned. */
  readonly cut: boolean;
  /**
   * Each value found, in the order found, for the fixture judge (T5803), which reads them in memory: no caller writes a
   * value anywhere.
   */
  readonly secrets: readonly FoundSecret[];
}

/** One secret value a result held: the kind it was kept as, and the id of every shape that matched it. */
export interface FoundSecret {
  readonly value: string;
  /** The description of the kind it was kept as: the first shape's that found it. */
  readonly kind: string;
  /** The ids of every shape that found it, once each (`assigned-secret`, `env-assignment`). */
  readonly shapes: readonly string[];
}

/** The text one result is scanned for at most, in characters; past it the rest stays as it is. */
export const REDACT_CAP = 1_000_000;

/** The accounts a kind names at most: enough to find whose secrets leaked, few enough for a task's description. */
export const MAX_ACCOUNTS = 5;

/** The levels of lists and records a changed answer keeps: far past any tool's answer, far short of what a host fails to print. */
export const KEPT_LEVELS = 500;

/** What stands in a changed answer for each list or record below its kept levels. */
export const TOO_DEEP = `[withheld: nested more than ${KEPT_LEVELS} levels deep]`;

/**
 * Replaces each secret in a tool's result before the model and the transcript see it (T1369 R7). Pass 1 scans the
 * string values up to the cap; pass 2 replaces every value found in EVERY string, so a token seen in `stdout` goes from
 * `stderr` too, and a value past the cap goes when it was found before it. The longest value goes first, so a password
 * inside a found URL leaves no part behind.
 */
export class ToolOutputRedactor {
  private readonly finders: readonly SecretFinder[];
  private readonly cap: number;

  constructor(finders: readonly SecretFinder[], cap: number = REDACT_CAP) {
    this.finders = finders;
    this.cap = cap;
  }

  redact(response: ToolAnswer): Redaction {
    const { found, accounts, cut } = this.scan(answerTexts(response));
    const secrets = [...found].map(([value, { kind, shapes }]): FoundSecret => ({ value, kind, shapes: [...shapes] }));
    if (found.size === 0) return { response, classes: [], accounts, cut, secrets };
    const longestFirst = [...found].sort(([a], [b]) => b.length - a.length);
    const replace = (text: string): string => longestFirst.reduce((out, [value, { kind }]) => out.split(value).join(`[redacted ${kind}]`), text);
    return { response: mapAnswer(response, replace), classes: [...new Set(secrets.map(({ kind }) => kind))], accounts, cut, secrets };
  }

  /**
   * Each secret value in `texts` with its kind, the first shape's that found it, and every shape that did; and each kept
   * kind's accounts; scanned up to the cap.
   */
  private scan(texts: readonly string[]): { found: Map<string, Found>; accounts: Map<string, string[]>; cut: boolean } {
    const found = new Map<string, Found>();
    const accounts = new Map<string, string[]>();
    let room = this.cap;
    let cut = false;
    for (const whole of texts) {
      const text = whole.slice(0, room);
      cut ||= text.length < whole.length;
      room -= text.length;
      for (const finder of this.finders) {
        for (const { id, value, description, account } of finder.hitsIn(text)) {
          let kept = found.get(value);
          if (kept === undefined) {
            kept = { kind: description, shapes: new Set() };
            found.set(value, kept);
          }
          kept.shapes.add(id);
          if (account !== undefined) noteAccount(accounts, kept.kind, account);
        }
      }
    }
    return { found, accounts, cut };
  }
}

/** A value's kind as kept, and the ids of the shapes that found it so far. */
interface Found {
  readonly kind: string;
  readonly shapes: Set<string>;
}

/** Adds `account` to the accounts named for `kind`, once, up to `MAX_ACCOUNTS`. */
function noteAccount(accounts: Map<string, string[]>, kind: string, account: string): void {
  const named = accounts.get(kind) ?? [];
  if (named.length < MAX_ACCOUNTS && !named.includes(account)) accounts.set(kind, [...named, account]);
}

function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

/**
 * Every string value in `value`, a tool's answer, depth first, as the redactor scans them; keys are not values. The
 * values still to read wait in a list of their own, so an answer of any depth is read to its end.
 */
export function answerTexts(value: unknown): string[] {
  const texts: string[] = [];
  const waiting: unknown[] = [value];
  while (waiting.length > 0) {
    const next = waiting.pop();
    if (typeof next === 'string') texts.push(next);
    const items = isList(next) ? next : isRecord(next) ? Object.values(next) : [];
    for (let index = items.length - 1; index >= 0; index -= 1) waiting.push(items[index]);
  }
  return texts;
}

/**
 * The answer in its own shape, each string in it changed. A list or record below `KEPT_LEVELS` is `TOO_DEEP` in the
 * copy: a host prints the copy with `JSON.stringify`, which throws on an answer a few thousand levels deep.
 */
function mapAnswer(answer: ToolAnswer, change: (text: string) => string): ToolAnswer {
  if (typeof answer === 'string') return change(answer);
  return isList(answer) ? mapList(answer, change, 1) : mapRecord(answer, change, 1);
}

/** `list` with its strings changed; it stands at `level`, the answer itself at 1. */
function mapList(list: readonly unknown[], change: (text: string) => string, level: number): readonly unknown[] {
  return list.map((item) => mapStrings(item, change, level + 1));
}

function mapRecord(record: JsonRecord, change: (text: string) => string, level: number): JsonRecord {
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, mapStrings(item, change, level + 1)]));
}

function mapStrings(value: unknown, change: (text: string) => string, level: number): unknown {
  if (typeof value === 'string') return change(value);
  if (!isList(value) && !isRecord(value)) return value;
  if (level > KEPT_LEVELS) return TOO_DEEP;
  return isList(value) ? mapList(value, change, level) : mapRecord(value, change, level);
}
