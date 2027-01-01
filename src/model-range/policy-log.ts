// The log of range changes (T391, slice P2b): `<kit home>/policy-log.jsonl`, one line per change `teamrig policy set`
// made to either store, so a person can see who changed their range, when and why, and read an old rule back.
import { join } from 'node:path';
import { readPolicyRules } from '../config/parse.ts';
import { ConfigReader, formatIssue } from '../config/reader.ts';
import type { PolicyRule } from '../config/types.ts';
import type { Files } from '../core/files.ts';
import { isRecord, stringField } from '../core/guards.ts';

export const POLICY_LOG_FILE_NAME = 'policy-log.jsonl';

/** The one format a line is written in; a line of any other reads as unreadable, never as a change. */
export const POLICY_LOG_FORMAT = 1;

/** The only way a range changes: the person's own run of `policy set` in their terminal. */
const BY_USER_TERMINAL = 'user-terminal';

/** The store a change was made in: the person's own file, or a team's config. */
export type PolicyStore = 'user' | 'project';

/** One change of one rule. The rule on each side is whole, its area and kind in it, so a line alone can undo the change. */
export interface PolicyLogLine {
  /** When the command wrote the line, an ISO instant. */
  readonly at: string;
  /** Whether the owner's key signed the change; false where the team it ran in had no key enrolled. */
  readonly signed: boolean;
  readonly scope: PolicyStore;
  /** The team the command ran in; for the project store, the team whose config changed. */
  readonly team: string;
  /** The place's rule before; undefined when the change made it. */
  readonly before?: PolicyRule;
  /** The place's rule after; undefined when the change cleared it. */
  readonly after?: PolicyRule;
  readonly reason: string;
}

/** A line of the log as a reader takes it: a change, or why the line is none (a hand edit or a newer format). */
export type PolicyLogEntry = { readonly kind: 'change'; readonly line: PolicyLogLine } | { readonly kind: 'unreadable'; readonly number: number; readonly why: string };

const FIELDS: ReadonlySet<string> = new Set(['v', 'at', 'by', 'signed', 'scope', 'team', 'before', 'after', 'reason']);

export function policyLogPath(kitHome: string): string {
  return join(kitHome, POLICY_LOG_FILE_NAME);
}

function isPolicyStore(value: unknown): value is PolicyStore {
  return value === 'user' || value === 'project';
}

/** One side of a change, `null` for none, read by the same parser as the stores; or why it is no rule. */
function parseSide(value: unknown, name: string, scope: PolicyStore): { readonly rule?: PolicyRule } | string {
  if (value === null) return {};
  const read = new ConfigReader();
  // A session may have left the team since, so an old line's area is not checked against the sessions of today.
  const [rule] = readPolicyRules(read, { rules: [value] }, name, scope === 'user' ? { allowed: false } : { allowed: true, check: () => undefined });
  const [issue] = read.issues;
  if (issue !== undefined) return formatIssue(issue);
  return rule === undefined ? `no ${name} rule` : { rule };
}

/** The change a line holds, or why it is no line the command writes. */
export function parsePolicyLogLine(text: string): PolicyLogLine | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'not JSON';
  }
  if (!isRecord(value)) return 'not a JSON object';
  if (value['v'] !== POLICY_LOG_FORMAT) return `format ${JSON.stringify(value['v'])}, not ${POLICY_LOG_FORMAT}`;
  const extra = Object.keys(value).find((key) => !FIELDS.has(key));
  if (extra !== undefined) return `unknown field "${extra}"`;
  const at = stringField(value, 'at');
  if (at === undefined || !Number.isFinite(Date.parse(at))) return 'no valid at';
  if (value['by'] !== BY_USER_TERMINAL) return `by is not ${BY_USER_TERMINAL}`;
  const signed = value['signed'];
  if (typeof signed !== 'boolean') return 'signed is not true or false';
  const scope = value['scope'];
  if (!isPolicyStore(scope)) return 'scope is not user or project';
  const team = stringField(value, 'team');
  if (team === undefined) return 'no team';
  const reason = stringField(value, 'reason');
  if (reason === undefined) return 'no reason';
  const before = parseSide(value['before'], 'before', scope);
  if (typeof before === 'string') return before;
  const after = parseSide(value['after'], 'after', scope);
  if (typeof after === 'string') return after;
  if (before.rule === undefined && after.rule === undefined) return 'no rule before or after';
  return {
    at,
    signed,
    scope,
    team,
    ...(before.rule === undefined ? {} : { before: before.rule }),
    ...(after.rule === undefined ? {} : { after: after.rule }),
    reason,
  };
}

/** Every non-blank line of the log's text, in order, each read as a change or as why it is none (numbered from 1). */
export function readPolicyLog(text: string): readonly PolicyLogEntry[] {
  return text.split('\n').flatMap((raw, index): readonly PolicyLogEntry[] => {
    const line = raw.trim();
    if (line === '') return [];
    const parsed = parsePolicyLogLine(line);
    return [typeof parsed === 'string' ? { kind: 'unreadable', number: index + 1, why: parsed } : { kind: 'change', line: parsed }];
  });
}

/**
 * Appends one whole line. The caller holds the policy lock, taken before the store's write, so a change and its line
 * stay in one hold. A last line a hand edit left without its newline gets one first, so the two never run together.
 */
export async function appendPolicyLog(files: Files, kitHome: string, line: PolicyLogLine): Promise<void> {
  const path = policyLogPath(kitHome);
  const current = (await files.read(path)) ?? '';
  const separator = current === '' || current.endsWith('\n') ? '' : '\n';
  const stored = {
    v: POLICY_LOG_FORMAT,
    at: line.at,
    by: BY_USER_TERMINAL,
    signed: line.signed,
    scope: line.scope,
    team: line.team,
    before: line.before ?? null,
    after: line.after ?? null,
    reason: line.reason,
  };
  await files.append(path, `${separator}${JSON.stringify(stored)}\n`);
}
