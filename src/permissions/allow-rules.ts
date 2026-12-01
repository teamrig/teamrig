import type { SecretScanner } from '../core/secrets.ts';
import type { HostAllowGrammar } from '../ports/host/permissions.ts';

/**
 * The host's permission allow rules, as `teamrig permissions trim` and the flags read them through the host's grammar
 * (`HostPermissions.allowGrammar`). An allow rule approves a call before the host's own check sees it, so a rule that
 * approves a whole tool or a program with any arguments skips the one check that stops an injected or mistaken action.
 * A host can save an approved command whole, so a rule can hold a credential (a URI with a password, a token) that stays
 * in the settings file; it is counted as its own class and goes too. A team keeps the rules on its
 * `permissions.keepAllow` list. Since a rule's text can hold such a value, a rule off that list is only ever counted by
 * its class, never shown.
 */

/** What tells that a rule holds a credential: the team's secret shapes. */
export type SecretFinder = Pick<SecretScanner, 'find'>;

/**
 * The shape of a rule on the keep-list: a tool, or a tool and a command with at most a trailing ` *` or `:*`. No other
 * `*`, no path or URL (`/`, `\`), no parenthesis and no line break, so a kept rule approves one command and its
 * arguments, never a program's every use or a file.
 */
export const KEEP_RULE_PATTERN = /^[A-Za-z][\w-]*(?:\([^*/\\()\r\n]+(?: \*|:\*)?\))?$/;

/** Which rules a trim removes: those that approve a whole tool or program or hold a credential, or every one off the keep-list. */
export type TrimMode = 'wide' | 'all';

/** Holds a value one of the secret shapes matches. The rule is read as the keep-list reads it, so a prefix rule ending in `secret:*` is not taken for a `secret:` assignment. */
export function holdsCredential(grammar: HostAllowGrammar, rule: string, secrets: SecretFinder): boolean {
  return secrets.find(grammar.normal(rule)) !== undefined;
}

/**
 * The class a rule is counted under: its tool class (`HostAllowGrammar.toolClass`), and `credential`, `wide` or
 * `exact`. A credential comes first: it is a reason to remove the rule whatever the rule approves.
 */
export function ruleClass(grammar: HostAllowGrammar, rule: string, secrets: SecretFinder): string {
  const kind = holdsCredential(grammar, rule, secrets) ? 'credential' : grammar.wide(rule) ? 'wide' : 'exact';
  return `${grammar.toolClass(rule)} ${kind}`;
}

/** The team's `permissions.keepAllow` list, read in the host's grammar: a rule on it stays, and so does one a kept wider rule covers. */
export class KeepList {
  readonly grammar: HostAllowGrammar;
  private readonly kept: ReadonlySet<string>;

  constructor(grammar: HostAllowGrammar, rules: readonly string[]) {
    this.grammar = grammar;
    this.kept = new Set(rules.map((rule) => grammar.normal(rule)));
  }

  keeps(rule: string): boolean {
    const normal = this.grammar.normal(rule);
    return this.kept.has(normal) || this.grammar.covering(normal).some((wider) => this.kept.has(wider));
  }
}

/** Rules counted by class, largest first, then by name. */
export type ClassCounts = readonly (readonly [string, number])[];

/** What a trim leaves of one allow list. */
export interface AllowTrim {
  /** The rules that stay, in their order. */
  readonly after: readonly string[];
  /** The kept rules that are on the keep-list; their text is safe to show. */
  readonly listed: readonly string[];
  /** The other kept rules (the exact ones off the list that hold no credential, when a wide trim leaves them), by class. */
  readonly keptOther: ClassCounts;
  /** The removed rules, by class. */
  readonly removed: ClassCounts;
}

function countByClass(grammar: HostAllowGrammar, rules: readonly string[], secrets: SecretFinder): ClassCounts {
  return mergeCounts([rules.map((rule): readonly [string, number] => [ruleClass(grammar, rule, secrets), 1])]);
}

/** Several class counts added up, largest first, then by name. */
export function mergeCounts(all: readonly ClassCounts[]): ClassCounts {
  const counts = new Map<string, number>();
  for (const [name, count] of all.flat()) {
    counts.set(name, (counts.get(name) ?? 0) + count);
  }
  return [...counts].sort(([leftName, left], [rightName, right]) => right - left || leftName.localeCompare(rightName));
}

/** The total of class counts. */
export function countOf(counts: ClassCounts): number {
  return counts.reduce((total, [, count]) => total + count, 0);
}

/** Splits an allow list into what a trim keeps and what it removes; a rule on the keep-list always stays. */
export function planAllowTrim(allow: readonly string[], keep: KeepList, mode: TrimMode, secrets: SecretFinder): AllowTrim {
  const { grammar } = keep;
  const removes = (rule: string): boolean => !keep.keeps(rule) && (mode === 'all' || grammar.wide(rule) || holdsCredential(grammar, rule, secrets));
  const after = allow.filter((rule) => !removes(rule));
  const listed = after.filter((rule) => keep.keeps(rule));
  return {
    after,
    listed,
    keptOther: countByClass(grammar, after.filter((rule) => !keep.keeps(rule)), secrets),
    removed: countByClass(grammar, allow.filter(removes), secrets),
  };
}

/** Class counts as text, such as `Bash wide 17, WebFetch exact 50`. */
export function formatCounts(counts: ClassCounts): string {
  return counts.map(([name, count]) => `${name} ${count}`).join(', ');
}
