import type { ActBinding } from '../owner-proof/verify.ts';
import type { AuditState } from './audit.ts';
import { requestSha256 } from './request.ts';
import { pinSha256 } from './runtime-pin.ts';

/** An owner act as the exec log binds it: every field but the host id, which the proof reads where it is signed. */
export type ExecOwnerAct = Omit<ActBinding, 'hostId'>;

/** The SHA-256 of what the log holds under request or runtime pin `id`, or undefined when it holds neither. */
function loggedSha256(state: AuditState, id: string): string | undefined {
  const record = state.records.get(id);
  if (record !== undefined) {
    return requestSha256(record.request);
  }
  const pinned = state.pins.get(id);
  return pinned === undefined ? undefined : pinSha256(pinned.pin);
}

/**
 * What the owner's key signs to approve request or runtime pin `id` of `team` (T7388): the id and the SHA-256 of what
 * the log holds under it, so a proof made for one request or pin approves no other, nor one that differs from it. The
 * approval and the check before a run both build it from the log, so they bind the same act. Undefined when the log
 * holds no such id.
 */
export function execApprovalAct(state: AuditState, team: string, id: string): ExecOwnerAct | undefined {
  const sha256 = loggedSha256(state, id);
  return sha256 === undefined ? undefined : { team, act: ['exec', 'approve', id, sha256], commit: null, cardDigest: null };
}
