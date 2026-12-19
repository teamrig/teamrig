import type { ActBinding } from '../owner-proof/verify.ts';
import type { AuditState } from './audit.ts';
import { requestSha256, type ExecRequest } from './request.ts';
import { pinSha256, type RuntimePin } from './runtime-pin.ts';

/** An owner act as the exec log binds it: every field but the host id, which the proof reads where it is signed. */
export type ExecOwnerAct = Omit<ActBinding, 'hostId'>;

function approvalAct(team: string, id: string, sha256: string): ExecOwnerAct {
  return { team, act: ['exec', 'approve', id, sha256], commit: null, cardDigest: null };
}

/** What the owner's key signs to approve `request` of `team`: its id and its SHA-256, so the proof approves no other. */
export function requestApprovalAct(team: string, request: ExecRequest): ExecOwnerAct {
  return approvalAct(team, request.id, requestSha256(request));
}

/** What the owner's key signs to approve runtime pin `pin` of `team`: its id and its SHA-256. */
export function pinApprovalAct(team: string, pin: RuntimePin): ExecOwnerAct {
  return approvalAct(team, pin.id, pinSha256(pin));
}

/**
 * What the owner's key signs to approve request or runtime pin `id` of `team` (T7388), as the log holds it: a proof
 * made for one request or pin approves no other, nor one that differs from it. The approval and the check before a
 * dry run or a run both build it from the log, so they bind the same act. Undefined when the log holds no such id.
 */
export function execApprovalAct(state: AuditState, team: string, id: string): ExecOwnerAct | undefined {
  const record = state.records.get(id);
  if (record !== undefined) {
    return requestApprovalAct(team, record.request);
  }
  const pinned = state.pins.get(id);
  return pinned === undefined ? undefined : pinApprovalAct(team, pinned.pin);
}
