import { isNonNegativeInteger, isRecord, isStringArray, type JsonRecord } from '../core/guards.ts';
import { localPath } from '../core/local-path.ts';
import type { TimeZone } from '../core/zone.ts';
import { parseOwnerProofRecord, type OwnerProofRecord } from '../owner-proof/record.ts';

/**
 * The owner's delegations (T2879, design T2743): an append-only log in the team's state folder where only the human
 * owner, at a terminal, grants one named class of an owner gate to a leader, or revokes it. Everything here is read
 * again on every read and fails closed (security C2): a shell can write the file as easily as the command can, so a
 * record the command would never write must never widen what is delegated.
 */

/** The format of a revoke and of a grant no owner key signed; a record of a version not named here suspends the log. */
export const DELEGATION_FORMAT = 1;

/**
 * The format of a grant the owner's key signed (T7417): format 1 and its `ownerProof`. Only such a grant is written in
 * it, so a team with no key enrolled keeps writing lines an older teamrig reads, and one with a key writes lines an
 * older teamrig reads as a suspended log, never as a grant it cannot check.
 */
export const PROVED_GRANT_FORMAT = 2;

/**
 * Owner gates no grant covers, whatever `ownerGates` lists: the owner's power over permissions and budget stays theirs.
 * Matched trimmed and in any case, as config keeps a gate as the team spells it (security F3).
 */
export const UNDELEGABLE_GATES: readonly string[] = ['permissions', 'budget'];

const gateKey = (gate: string): string => gate.trim().toLowerCase();

/** Whether no grant may cover `gate`: one of UNDELEGABLE_GATES in any spelling, or a gate the team marks a security gate. */
export function undelegable(gate: string, securityGates: readonly string[]): boolean {
  const key = gateKey(gate);
  return UNDELEGABLE_GATES.includes(key) || securityGates.some((security) => gateKey(security) === key);
}

/** A grant ends at most this many days after it was written, so one never lingers; granting again renews it. */
export const MAX_GRANT_DAYS = 90;

/** A class name: lowercase words joined by hyphens, as the conditions doc and the task lines spell it. */
export const CLASS_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** An evidence file's name: lowercase words joined by hyphens (archive, dry-run, parity), on write and on read. */
export const EVIDENCE_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** `to` naming the team's lead by role, so a grant follows `roles.lead` when the lead session changes. */
export const LEAD_ROLE = 'lead';

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** How far ahead of the reader's clock a grant's `at` may be: two hosts' clocks drift, a log written in the future does not. */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface Grant {
  readonly kind: 'grant';
  readonly class: string;
  /** The owner gate the class falls under, spelt as `ownerGates` spells it. */
  readonly gate: string;
  /** `lead`, or a session id that leads others. */
  readonly to: string;
  /** The absolute path of the owner's conditions doc for the class. */
  readonly conditions: string;
  /** The conditions doc's sha256 when granted: a doc that differs suspends the grant (CHANGED). */
  readonly sha256: string;
  /** The last day the grant holds, `YYYY-MM-DD` on the team's clock. */
  readonly until: string;
  /** The evidence files each use must carry, by name. */
  readonly evidence: readonly string[];
  /** How many first uses wait out the veto window. */
  readonly trialUses: number;
  /** How long a trial use waits for the owner's veto. */
  readonly vetoHours: number;
  /** The register's owner source. */
  readonly by: string;
  /** When it was written, an ISO instant. */
  readonly at: string;
  /**
   * The owner key's proof of this grant (T7417), kept while the team's owner proof is on: every read checks it again
   * against the grant as the line holds it (grantAct), since any process of the owner's user can append a line.
   */
  readonly ownerProof?: OwnerProofRecord;
}

export interface Revoke {
  readonly kind: 'revoke';
  readonly class: string;
  readonly by: string;
  readonly at: string;
  readonly note?: string;
}

export type DelegationRecord = Grant | Revoke;

const GRANT_FIELDS: ReadonlySet<string> = new Set(['v', 'kind', 'class', 'gate', 'to', 'conditions', 'sha256', 'until', 'evidence', 'trialUses', 'vetoHours', 'by', 'at']);
const PROVED_GRANT_FIELDS: ReadonlySet<string> = new Set([...GRANT_FIELDS, 'ownerProof']);
const REVOKE_FIELDS: ReadonlySet<string> = new Set(['v', 'kind', 'class', 'by', 'at', 'note']);

/** What a grant is checked against on every read. */
export interface DelegationRules {
  readonly ownerGates: readonly string[];
  /** The owner gates whose cards need the security verdict [securityGates]: never delegated either. */
  readonly securityGates: readonly string[];
  readonly ownerSource: string;
  /** The session a grant's `to` names, when it leads others (the lead by role, or a leader by id); else undefined. */
  readonly delegateOf: (to: string) => string | undefined;
  /** The team's clock, on which `until` is a day. */
  readonly zone: TimeZone;
}

/** active: in force; lapsed: past its `until`; revoked; invalid: fails a read-time check; changed: its doc moved. */
export type DelegationStatus = 'active' | 'lapsed' | 'revoked' | 'invalid' | 'changed';

/** The latest grant of one class and where it stands. */
export interface ClassDelegation {
  readonly class: string;
  readonly status: DelegationStatus;
  readonly grant: Grant;
  /** The session `to` names now, when it leads others. */
  readonly delegate: string | undefined;
  /** Why it is not active: the failed check, the revoke's note, the lapsed day, the moved doc. */
  readonly reason: string | undefined;
}

export interface DelegationFold {
  /** Set when a line is damaged, unknown or out of time order: every delegation of the team is suspended. */
  readonly suspended: string | undefined;
  /** The latest grant of each class, in the order the classes were first granted. */
  readonly classes: readonly ClassDelegation[];
}

/** The record a line holds, or why it is no record the command writes. */
export function parseDelegationLine(line: string): DelegationRecord | string {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return 'not JSON';
  }
  if (!isRecord(value)) {
    return 'not a JSON object';
  }
  const version = value['v'];
  if (version !== DELEGATION_FORMAT && version !== PROVED_GRANT_FORMAT) {
    return `format ${JSON.stringify(version)}, not ${DELEGATION_FORMAT} or ${PROVED_GRANT_FORMAT}`;
  }
  const kind = value['kind'];
  if (kind === 'grant') {
    return version === PROVED_GRANT_FORMAT ? parseProvedGrant(value) : parseGrant(value, GRANT_FIELDS);
  }
  if (kind === 'revoke') {
    return version === DELEGATION_FORMAT ? parseRevoke(value) : `a revoke in format ${PROVED_GRANT_FORMAT}, which only a signed grant takes`;
  }
  return `unknown kind ${JSON.stringify(kind)}`;
}

/** The format a record is written in: a grant carrying the owner's proof in its own, every other in format 1. */
export function recordFormat(record: DelegationRecord): number {
  return record.kind === 'grant' && record.ownerProof !== undefined ? PROVED_GRANT_FORMAT : DELEGATION_FORMAT;
}

function unknownField(record: JsonRecord, known: ReadonlySet<string>): string | undefined {
  const extra = Object.keys(record).find((key) => !known.has(key));
  return extra === undefined ? undefined : `unknown field "${extra}"`;
}

function nonEmpty(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function isInstant(value: string): boolean {
  return Number.isFinite(Date.parse(value));
}

/** A format 2 grant: format 1's fields and an owner proof in form, which it never lacks. */
function parseProvedGrant(record: JsonRecord): Grant | string {
  const grant = parseGrant(record, PROVED_GRANT_FIELDS);
  if (typeof grant === 'string') {
    return grant;
  }
  const ownerProof = parseOwnerProofRecord(record['ownerProof']);
  return typeof ownerProof === 'string' ? `grant of ${grant.class}: ${ownerProof}` : { ...grant, ownerProof };
}

function parseGrant(record: JsonRecord, fields: ReadonlySet<string>): Grant | string {
  const extra = unknownField(record, fields);
  if (extra !== undefined) {
    return extra;
  }
  const [cls, gate, to, conditions, sha256, until, by, at] = ['class', 'gate', 'to', 'conditions', 'sha256', 'until', 'by', 'at'].map((key) => nonEmpty(record, key));
  const evidence = record['evidence'];
  const trialUses = record['trialUses'];
  const vetoHours = record['vetoHours'];
  if (cls === undefined || !CLASS_PATTERN.test(cls)) return 'grant with no valid class';
  if (gate === undefined || to === undefined || conditions === undefined || by === undefined) return `grant of ${cls} missing gate, to, conditions or by`;
  // Every session start hashes an active grant's doc, so a UNC or device path would send the owner's NTLM hash to the
  // host a hand-written line names (security T2898 F1): the line suspends the log before anything opens it.
  if (localPath(conditions) === undefined) return `grant of ${cls} with a conditions path that is not a local absolute path`;
  if (sha256 === undefined || !SHA256_PATTERN.test(sha256)) return `grant of ${cls} with no sha256 of its conditions doc`;
  if (until === undefined || !DAY_PATTERN.test(until)) return `grant of ${cls} with no until day`;
  if (at === undefined || !isInstant(at)) return `grant of ${cls} with no valid at`;
  if (!isStringArray(evidence) || evidence.length === 0 || evidence.some((name) => !EVIDENCE_NAME.test(name))) return `grant of ${cls} with no evidence names`;
  if (!isNonNegativeInteger(trialUses)) return `grant of ${cls} with a bad trialUses`;
  if (typeof vetoHours !== 'number' || !Number.isFinite(vetoHours) || vetoHours <= 0) return `grant of ${cls} with a bad vetoHours`;
  return { kind: 'grant', class: cls, gate, to, conditions, sha256, until, evidence, trialUses, vetoHours, by, at };
}

function parseRevoke(record: JsonRecord): Revoke | string {
  const extra = unknownField(record, REVOKE_FIELDS);
  if (extra !== undefined) {
    return extra;
  }
  const cls = nonEmpty(record, 'class');
  const by = nonEmpty(record, 'by');
  const at = nonEmpty(record, 'at');
  const note = record['note'];
  if (cls === undefined || !CLASS_PATTERN.test(cls)) return 'revoke with no valid class';
  if (by === undefined || at === undefined || !isInstant(at)) return `revoke of ${cls} missing by or a valid at`;
  if (note !== undefined && typeof note !== 'string') return `revoke of ${cls} with a note that is not text`;
  return note === undefined ? { kind: 'revoke', class: cls, by, at } : { kind: 'revoke', class: cls, by, at, note };
}

/** The last day a grant written at `at` may hold, on the team's clock. */
export function latestUntil(at: Date, zone: TimeZone): string {
  return zone.day(new Date(at.getTime() + MAX_GRANT_DAYS * MS_PER_DAY));
}

/**
 * Why a grant fails the read-time checks (security C2) at `now`, or undefined when it passes them. `until` is bounded
 * from `at`, so `at` is bounded by `now`: a grant dated ahead would otherwise hold past the 90 days (security F2).
 */
export function grantProblem(grant: Grant, rules: DelegationRules, now: Date): string | undefined {
  if (!rules.ownerGates.includes(grant.gate)) {
    return `gate "${grant.gate}" is not one of ownerGates`;
  }
  if (undelegable(grant.gate, rules.securityGates)) {
    return `gate "${grant.gate}" is never delegated`;
  }
  if (grant.by !== rules.ownerSource) {
    return `written by "${grant.by}", not the owner source "${rules.ownerSource}"`;
  }
  const at = new Date(grant.at);
  if (at.getTime() > now.getTime() + MAX_CLOCK_SKEW_MS) {
    return `granted at ${grant.at}, later than now`;
  }
  if (grant.until < rules.zone.day(at)) {
    return `until ${grant.until} is before the day it was granted`;
  }
  if (grant.until > latestUntil(at, rules.zone)) {
    return `until ${grant.until} is more than ${MAX_GRANT_DAYS} days after the grant`;
  }
  if (rules.delegateOf(grant.to) === undefined) {
    return `"${grant.to}" leads no session of this team`;
  }
  return undefined;
}

/**
 * The log's text folded at `now`: the latest grant of each class with where it stands. A damaged line, a record of an
 * unknown kind, version or field, a revoke of a class never granted, or a record older than the one before it
 * suspends every delegation of the team (security C2), so a hand-edited log stops delegating instead of widening it.
 * A grant whose conditions doc moved is still active here; `markChanged` reads the docs.
 */
export function foldDelegations(text: string, rules: DelegationRules, now: Date): DelegationFold {
  const latest = new Map<string, { grant: Grant; revoke: Revoke | undefined }>();
  let previous = Number.NEGATIVE_INFINITY;
  let suspended: string | undefined;
  text.split('\n').forEach((line, index) => {
    const raw = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (suspended !== undefined || raw.trim() === '') {
      return;
    }
    const record = parseDelegationLine(raw);
    if (typeof record === 'string') {
      suspended = `line ${index + 1}: ${record}`;
      return;
    }
    const at = Date.parse(record.at);
    if (at < previous) {
      suspended = `line ${index + 1}: written before the line above it`;
      return;
    }
    previous = at;
    if (record.kind === 'grant') {
      latest.set(record.class, { grant: record, revoke: undefined });
      return;
    }
    const held = latest.get(record.class);
    if (held === undefined) {
      suspended = `line ${index + 1}: a revoke of ${record.class}, which was never granted`;
      return;
    }
    latest.set(record.class, { grant: held.grant, revoke: record });
  });
  const today = rules.zone.day(now);
  const classes = [...latest.values()].map(({ grant, revoke }): ClassDelegation => {
    const delegate = rules.delegateOf(grant.to);
    const shown = { class: grant.class, grant, delegate };
    if (revoke !== undefined) {
      return { ...shown, status: 'revoked', reason: `revoked ${revoke.at}${revoke.note === undefined ? '' : `: ${revoke.note}`}` };
    }
    const problem = grantProblem(grant, rules, now);
    if (problem !== undefined) {
      return { ...shown, status: 'invalid', reason: problem };
    }
    if (today > grant.until) {
      return { ...shown, status: 'lapsed', reason: `lapsed after ${grant.until}` };
    }
    return { ...shown, status: 'active', reason: undefined };
  });
  return { suspended, classes };
}

/**
 * The fold with each active grant whose conditions doc now hashes to something else, or is gone, marked changed:
 * an edited doc suspends its grant until the owner grants again. `hashes` maps each active grant's doc path to its
 * sha256 now, or null when there is no file.
 */
export function markChanged(fold: DelegationFold, hashes: ReadonlyMap<string, string | null>): DelegationFold {
  return {
    suspended: fold.suspended,
    classes: fold.classes.map((entry) => {
      if (entry.status !== 'active') {
        return entry;
      }
      const now = hashes.get(entry.grant.conditions);
      if (now === entry.grant.sha256) {
        return entry;
      }
      return { ...entry, status: 'changed', reason: now === null || now === undefined ? `no conditions doc at ${entry.grant.conditions}` : `the conditions doc changed since the grant` };
    }),
  };
}

/**
 * The fold with each active grant whose class `problems` names marked invalid for that reason: the read-time checks a
 * pure fold cannot make, such as the owner's proof (T7417), which reads the pins, this host and the nonce ledger.
 */
export function markInvalid(fold: DelegationFold, problems: ReadonlyMap<string, string>): DelegationFold {
  return {
    suspended: fold.suspended,
    classes: fold.classes.map((entry) => {
      const problem = problems.get(entry.class);
      return entry.status !== 'active' || problem === undefined ? entry : { ...entry, status: 'invalid', reason: problem };
    }),
  };
}

/** The grants in force: none while the log is suspended. */
export function activeDelegations(fold: DelegationFold): readonly ClassDelegation[] {
  return fold.suspended === undefined ? fold.classes.filter((entry) => entry.status === 'active') : [];
}
