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
   * The kinds of `classes` someone must rotate, in the same order: each with a value its issuer could have made. A kind
   * whose every value failed its issuer's check digits (T4805: a fixture, a canary) is masked but left out, and so is a
   * value only when every hit for it says so; empty when none.
   */
  readonly rotate: readonly string[];
  /**
   * The accounts each kind's secrets belong to, by the kind's description (`login app at github.com`): once each, at
   * most `MAX_ACCOUNTS`, in the order found; a kind with none is absent. A value found by several shapes names its
   * account under the kind it was kept as.
   */
  readonly accounts: ReadonlyMap<string, readonly string[]>;
  /** True when the result held more text than the cap: the rest was not scanned. */
  readonly cut: boolean;
}

/** The text one result is scanned for at most, in characters; past it the rest stays as it is. */
export const REDACT_CAP = 1_000_000;

/** The accounts a kind names at most: enough to find whose secrets leaked, few enough for a task's description. */
export const MAX_ACCOUNTS = 5;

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
    const { found, issued, accounts, cut } = this.scan(stringsOf(response));
    if (found.size === 0) return { response, classes: [], rotate: [], accounts, cut };
    const longestFirst = [...found].sort(([a], [b]) => b.length - a.length);
    const replace = (text: string): string => longestFirst.reduce((out, [value, description]) => out.split(value).join(`[redacted ${description}]`), text);
    const classes = [...new Set(found.values())];
    const rotated = new Set([...found].flatMap(([value, kind]) => (issued.has(value) ? [kind] : [])));
    return { response: mapAnswer(response, replace), classes, rotate: classes.filter((kind) => rotated.has(kind)), accounts, cut };
  }

  /**
   * Each secret value in `texts` with its description, the first one found kept; the values some hit did not mark
   * unissued; and each kept kind's accounts; scanned up to the cap.
   */
  private scan(texts: readonly string[]): { found: Map<string, string>; issued: Set<string>; accounts: Map<string, string[]>; cut: boolean } {
    const found = new Map<string, string>();
    const issued = new Set<string>();
    const accounts = new Map<string, string[]>();
    let room = this.cap;
    let cut = false;
    for (const whole of texts) {
      const text = whole.slice(0, room);
      cut ||= text.length < whole.length;
      room -= text.length;
      for (const finder of this.finders) {
        for (const { value, description, account, unissued } of finder.hitsIn(text)) {
          let kind = found.get(value);
          if (kind === undefined) {
            kind = description;
            found.set(value, kind);
          }
          if (unissued !== true) issued.add(value);
          if (account !== undefined) noteAccount(accounts, kind, account);
        }
      }
    }
    return { found, issued, accounts, cut };
  }
}

/** Adds `account` to the accounts named for `kind`, once, up to `MAX_ACCOUNTS`. */
function noteAccount(accounts: Map<string, string[]>, kind: string, account: string): void {
  const named = accounts.get(kind) ?? [];
  if (named.length < MAX_ACCOUNTS && !named.includes(account)) accounts.set(kind, [...named, account]);
}

function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

/** Every string value in `value`, depth first; keys are not values. */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (isList(value)) return value.flatMap(stringsOf);
  return isRecord(value) ? Object.values(value).flatMap(stringsOf) : [];
}

/** The answer in its own shape, each string in it changed. */
function mapAnswer(answer: ToolAnswer, change: (text: string) => string): ToolAnswer {
  if (typeof answer === 'string') return change(answer);
  if (isList(answer)) return answer.map((item) => mapStrings(item, change));
  return mapRecord(answer, change);
}

function mapRecord(record: JsonRecord, change: (text: string) => string): JsonRecord {
  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, mapStrings(item, change)]));
}

function mapStrings(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === 'string') return change(value);
  if (isList(value)) return value.map((item) => mapStrings(item, change));
  return isRecord(value) ? mapRecord(value, change) : value;
}
