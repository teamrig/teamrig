import { createHash } from 'node:crypto';
import type { Files } from '../core/files.ts';
import type { PinnedKey } from './pin.ts';

/** The version of the enrolment record's shape, written for a human reading it; the read never parses it. */
export const ENROLMENT_RECORD_VERSION = 1;

export interface EnrolmentDeps {
  readonly files: Pick<Files, 'read' | 'createExclusive'>;
  readonly path: string;
  readonly now: () => number;
}

/** The record's text: which keys were pinned when teamrig first saw a pin, by id, algorithm and the sha256 of the PEM. */
export function enrolmentText(pins: readonly PinnedKey[], at: number): string {
  const keys = pins.map((pin) => ({ keyId: pin.keyId, algorithm: pin.algorithm, publicKeySha256: createHash('sha256').update(pin.publicKeyPem).digest('hex') }));
  return `${JSON.stringify({ v: ENROLMENT_RECORD_VERSION, firstSeen: new Date(at).toISOString(), keys })}\n`;
}

/** Whether the enrolment record is there, reading only: any text in it, a damaged one too, counts (fail closed). */
export async function enrolmentOnRecord(files: Pick<Files, 'read'>, path: string): Promise<boolean> {
  return (await files.read(path)) !== undefined;
}

/**
 * Whether the team's owner ever enrolled a key (T4758 C4 b, security T5908 G1), keeping the answer past a config that
 * lost its pins: a write that empties `owner.proof.pins`, or a parser that dropped a bad PEM, then turns the proof
 * down rather than off. The first read that sees a pin writes the record, so every route that pins a key (the hand
 * step, config set, owner enrol) is recorded without one of its own. The record is created once and never changed:
 * its being there is the answer, so any text in it, a damaged one too, reads as enrolled (fail closed), and two
 * readers racing to write it leave the first one's. Only the owner's audited hand step removes it, to turn the proof
 * off for good; the off-account copy of the pin history (C4 b's remote half) is what catches a removal by anyone else.
 */
export async function enrolmentRecorded(deps: EnrolmentDeps, pins: readonly PinnedKey[]): Promise<boolean> {
  if (await enrolmentOnRecord(deps.files, deps.path)) return true;
  if (pins.length === 0) return false;
  await deps.files.createExclusive(deps.path, enrolmentText(pins, deps.now()));
  return true;
}
