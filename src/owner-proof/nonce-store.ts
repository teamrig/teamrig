import type { Files } from '../core/files.ts';
import { isRecord, isStringArray, numberField, stringField, type JsonRecord } from '../core/guards.ts';
import type { Clock, Mutex } from '../core/lock.ts';
import { instantOf, isHex64 } from './challenge-shape.ts';
import { issueNonce, keepAct, newNonce, nonceState, pruneNonces, useNonce, type KeptAct, type NonceEntry } from './nonces.ts';
import type { NonceState } from './verify.ts';

/**
 * The version of the ledger file's shape; a file of another version is refused, never guessed at. Version 2 records
 * the event that spent each nonce; version 1 had only a used mark and was never written outside tests (the proof
 * adapter shipped as none), so it is refused like any other. Version 3 adds the act a spent nonce signed (T7521).
 */
export const NONCE_LEDGER_VERSION = 3;

/**
 * The version of a ledger that keeps no act, read and still written as such: an older teamrig reads it until the first
 * act is kept, and from then on refuses the file instead of dropping that act on its next write.
 */
const NO_KEPT_ACT_VERSION = 2;

/** A ledger file teamrig cannot read: every proof is refused while it stays so, since a lost "used" mark is a replay. */
export class NonceLedgerError extends Error {
  constructor(path: string, why: string) {
    super(`the owner-proof nonce ledger ${path} cannot be read (${why}); no owner proof is taken until it is fixed`);
    this.name = 'NonceLedgerError';
  }
}

export interface NonceLedgerDeps {
  readonly files: Files;
  /** Held across each read and write, so two acts never spend one nonce or lose each other's entries. */
  readonly mutex: Mutex;
  readonly clock: Clock;
  readonly path: string;
  /** How long past its expiry an entry is kept, so a late proof reads as expired rather than unknown. */
  readonly graceMs: number;
  readonly random?: ((size: number) => Buffer) | undefined;
}

/** An act the ledger kept, with the nonce that signed it. */
export interface KeptNonce extends KeptAct {
  readonly nonce: string;
}

function keptOf(value: unknown): KeptAct | undefined {
  if (!isRecord(value)) return undefined;
  const issuedAt = stringField(value, 'issuedAt');
  const act = value['act'];
  if (issuedAt === undefined || instantOf(issuedAt) === undefined || !isStringArray(act) || act.length === 0) return undefined;
  return { issuedAt, act };
}

function entryOf(value: unknown): NonceEntry | undefined {
  if (!isRecord(value)) return undefined;
  const nonce = stringField(value, 'nonce');
  const actDigest = stringField(value, 'actDigest');
  const expires = numberField(value, 'expires');
  const spentBy = value['spentBy'];
  if (nonce === undefined || !isHex64(nonce) || actDigest === undefined || !isHex64(actDigest)) return undefined;
  if (expires === undefined || !(spentBy === null || (typeof spentBy === 'string' && spentBy.length > 0))) return undefined;
  if (!('kept' in value)) return { nonce, actDigest, expires, spentBy };
  const kept = keptOf(value['kept']);
  return kept === undefined || spentBy === null ? undefined : { nonce, actDigest, expires, spentBy, kept };
}

/** The ledger's entries from its file's text; missing text is an empty ledger, anything unreadable throws. */
export function parseLedger(text: string | undefined, path: string): readonly NonceEntry[] {
  if (text === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new NonceLedgerError(path, 'not JSON');
  }
  if (!isRecord(parsed) || (parsed['v'] !== NONCE_LEDGER_VERSION && parsed['v'] !== NO_KEPT_ACT_VERSION)) throw new NonceLedgerError(path, 'unknown version');
  const nonces = parsed['nonces'];
  if (!Array.isArray(nonces)) throw new NonceLedgerError(path, 'no nonce list');
  return nonces.map((value: unknown, index) => {
    const entry = entryOf(value);
    if (entry === undefined) throw new NonceLedgerError(path, `entry ${index} is damaged`);
    return entry;
  });
}

/** The ledger file's text. */
export function ledgerText(entries: readonly NonceEntry[]): string {
  const nonces: JsonRecord[] = entries.map((each) => ({
    nonce: each.nonce,
    actDigest: each.actDigest,
    expires: each.expires,
    spentBy: each.spentBy,
    ...(each.kept === undefined ? {} : { kept: { issuedAt: each.kept.issuedAt, act: each.kept.act } }),
  }));
  const v = entries.some((each) => each.kept !== undefined) ? NONCE_LEDGER_VERSION : NO_KEPT_ACT_VERSION;
  return `${JSON.stringify({ v, nonces })}\n`;
}

/**
 * The team's ledger of owner-proof nonces, kept in one file. Each call reads, changes and writes it whole under the
 * mutex, and drops entries past their expiry and grace on the way.
 */
export class NonceLedger {
  private readonly deps: NonceLedgerDeps;

  constructor(deps: NonceLedgerDeps) {
    this.deps = deps;
  }

  /** A fresh nonce, written to the ledger for the act whose digest is given, until `expires` (ms since the epoch). */
  issue(actDigest: string, expires: number): Promise<string> {
    return this.change((entries) => {
      const nonce = newNonce(this.deps.random);
      return { entries: issueNonce(entries, { nonce, actDigest, expires }), result: nonce };
    });
  }

  /**
   * What the ledger knew of the nonce, for `verifyProof`, with the nonce spent by `spentBy` (the act id
   * its proof record holds) and written back before this returns: a proof is checked against the state it had, and
   * no second call can spend it, whatever the check says.
   */
  take(nonce: string, spentBy: string): Promise<NonceState> {
    return this.change((entries) => {
      const state = nonceState(entries, nonce);
      return { entries: useNonce(entries, nonce, spentBy).entries, result: state };
    });
  }

  /** Keeps the act the spent nonce signed, once its line is in the owner-act log (T7521). */
  keep(nonce: string, kept: KeptAct): Promise<void> {
    return this.change((entries) => ({ entries: keepAct(entries, nonce, kept), result: undefined }));
  }

  /** What the ledger knows of the nonce, changing nothing: for `verifyRecordedProof` when an approved act runs. */
  read(nonce: string): Promise<NonceState> {
    return this.look((entries) => nonceState(entries, nonce));
  }

  /** Every act kept, in the order the nonces were issued, changing nothing: what the owner-act log must still hold. */
  keptActs(): Promise<readonly KeptNonce[]> {
    return this.look((entries) => entries.flatMap(({ nonce, kept }) => (kept === undefined ? [] : [{ nonce, issuedAt: kept.issuedAt, act: kept.act }])));
  }

  private look<T>(ask: (entries: readonly NonceEntry[]) => T): Promise<T> {
    const { files, mutex, clock, path, graceMs } = this.deps;
    return mutex.run(async () => ask(pruneNonces(parseLedger(await files.read(path), path), clock.now(), graceMs)));
  }

  private change<T>(step: (entries: readonly NonceEntry[]) => { readonly entries: readonly NonceEntry[]; readonly result: T }): Promise<T> {
    const { files, mutex, clock, path, graceMs } = this.deps;
    return mutex.run(async () => {
      const read = parseLedger(await files.read(path), path);
      const { entries, result } = step(pruneNonces(read, clock.now(), graceMs));
      await files.write(path, ledgerText(entries));
      return result;
    });
  }
}
