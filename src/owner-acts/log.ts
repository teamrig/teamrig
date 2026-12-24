import { isRecord, isStringArray, stringField } from '../core/guards.ts';
import type { Files } from '../core/files.ts';
import type { Mutex } from '../core/lock.ts';
import { parseOwnerProofRecord, type OwnerProofRecord } from '../owner-proof/record.ts';

/**
 * The owner-act log (T7521): one line per owner-only change the owner's key signed (config set of an owner-settable
 * key, roles grant and revoke, budget setup), so a later reader can check that the team's config still holds what the
 * owner signed. The write gate alone does not hold: any process of the owner's user can edit the config by hand, and
 * can append a line here too, so a reader checks every line's proof again against its own words, never trusting it.
 */

/** The one format a line is written in; a line of any other reads as unreadable, never as a signed act. */
export const OWNER_ACT_FORMAT = 1;

/** One owner-only act as the command ran it: when, the words the owner's key signed, and that proof. */
export interface OwnerActLine {
  /** When the command wrote the line, an ISO instant: the proof's challenge must be issued with it. */
  readonly at: string;
  /** The act's words, as the key signed them (the challenge's act): the only part of the line a reader believes. */
  readonly act: readonly string[];
  readonly ownerProof: OwnerProofRecord;
}

/** A line of the log as a reader takes it: an act, or why the line is none (a hand edit or a newer format). */
export type OwnerActEntry = { readonly kind: 'act'; readonly line: OwnerActLine } | { readonly kind: 'unreadable'; readonly number: number; readonly why: string };

const FIELDS: ReadonlySet<string> = new Set(['v', 'at', 'act', 'ownerProof']);

/** The act a line holds, or why it is no line the commands write. */
export function parseOwnerActLine(text: string): OwnerActLine | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'not JSON';
  }
  if (!isRecord(value)) return 'not a JSON object';
  if (value['v'] !== OWNER_ACT_FORMAT) return `format ${JSON.stringify(value['v'])}, not ${OWNER_ACT_FORMAT}`;
  const extra = Object.keys(value).find((key) => !FIELDS.has(key));
  if (extra !== undefined) return `unknown field "${extra}"`;
  const at = stringField(value, 'at');
  if (at === undefined || !Number.isFinite(Date.parse(at))) return 'no valid at';
  const act = value['act'];
  if (!isStringArray(act) || act.length === 0) return 'no act words';
  const ownerProof = parseOwnerProofRecord(value['ownerProof']);
  if (typeof ownerProof === 'string') return ownerProof;
  return { at, act, ownerProof };
}

/** Every non-blank line of the log's text, in order, each read as an act or as why it is none (numbered from 1). */
export function readOwnerActs(text: string): readonly OwnerActEntry[] {
  const entries: OwnerActEntry[] = [];
  text.split('\n').forEach((raw, index) => {
    const line = raw.trim();
    if (line === '') return;
    const parsed = parseOwnerActLine(line);
    entries.push(typeof parsed === 'string' ? { kind: 'unreadable', number: index + 1, why: parsed } : { kind: 'act', line: parsed });
  });
  return entries;
}

/** The files and lock the owner-act log is read and written through. */
export interface OwnerActPorts {
  readonly files: Files;
  readonly mutex: Mutex;
}

/** The team's owner-act log (`state/owner-acts.jsonl`), append-only. */
export class OwnerActLog {
  readonly path: string;
  private readonly ports: OwnerActPorts;

  constructor(ports: OwnerActPorts, path: string) {
    this.ports = ports;
    this.path = path;
  }

  /** Every line as it stands; no file reads as no acts. */
  async read(): Promise<readonly OwnerActEntry[]> {
    return readOwnerActs((await this.ports.files.read(this.path)) ?? '');
  }

  /**
   * Appends one whole line under the log's lock; a last line written by hand without its newline gets one first, so
   * the two never run together into one line that reads as neither.
   */
  async append(line: OwnerActLine): Promise<void> {
    await this.ports.mutex.run(async () => {
      const current = (await this.ports.files.read(this.path)) ?? '';
      const separator = current === '' || current.endsWith('\n') ? '' : '\n';
      await this.ports.files.append(this.path, `${separator}${JSON.stringify({ v: OWNER_ACT_FORMAT, at: line.at, act: line.act, ownerProof: line.ownerProof })}\n`);
    });
  }
}
