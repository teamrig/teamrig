import { randomBytes } from 'node:crypto';
import type { KitConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import { readHostId } from '../core/host-id.ts';
import type { OwnerApprovalPorts } from '../merge/owner-approval.ts';
import { OwnerActLog } from '../owner-acts/log.ts';
import { enrolmentRecorded } from '../owner-proof/enrolment.ts';
import { NonceLedger } from '../owner-proof/nonce-store.ts';
import { proveAct, type ProveOutcome, type ProveRefusal, type ShownAct } from '../owner-proof/prove.ts';
import { proofState, type ProofState } from '../owner-proof/state.ts';
import type { ActBinding } from '../owner-proof/verify.ts';
import { fileLockOf, type FileLockRuntime } from './file-locks.ts';
import type { CliRuntime } from './runtime.ts';

/** The runtime parts an owner-only act's proof takes. */
export type OwnerProofRuntime = FileLockRuntime & Pick<CliRuntime, 'ownerProof' | 'out'>;

/**
 * The approval a hire or a burst records when the owner's key signed it, in place of a typed --approved-by name; the
 * hires made for a key-signed burst inherit it (hire --burst).
 */
export const OWNER_KEY_APPROVAL = "the owner's key";

/** How long past its expiry a nonce stays in the ledger, so a late proof reads as expired rather than unknown. */
export const NONCE_GRACE_MS = 86_400_000;

/**
 * Whether the team's owner-only acts ask for a proof. The adapter is asked whether it is ready only when a pin is
 * there to sign with. The team's enrolment record (written at the first read that sees a pin) keeps a config that
 * lost its pins turned down rather than off (security T5908 G1).
 */
export async function teamProofState(
  runtime: Pick<CliRuntime, 'ownerProof' | 'files' | 'clock'>,
  paths: Pick<TeamPaths, 'ownerProofEnrolment'>,
  config: KitConfig,
): Promise<ProofState> {
  const { proof } = config.owner;
  const recorded = await enrolmentRecorded({ files: runtime.files, path: paths.ownerProofEnrolment, now: () => runtime.clock.now() }, proof.pins);
  const adapterAvailable = proof.pins.length > 0 && (await runtime.ownerProof(proof.adapter).readiness()).kind === 'ready';
  return proofState({ proof, adapterAvailable, enrolmentRecorded: recorded });
}

/** The act to prove, as teamrig is about to run it; the host id is this machine's, read at the proof. */
export type OwnerAct = Omit<ActBinding, 'hostId'>;

/** This machine's host id under the kit home, written at its first read: the one a proof signed here names. */
export function ownerProofHostId(runtime: Pick<FileLockRuntime, 'files'>, paths: Pick<TeamPaths, 'kitHome'>): Promise<string> {
  return readHostId(runtime.files, paths.kitHome, () => randomBytes(16).toString('hex'));
}

/** The team's ledger of the nonces its owner proofs were issued and spent with. */
export function ownerProofLedger(runtime: FileLockRuntime, paths: Pick<TeamPaths, 'ownerProofNonces' | 'ownerProofNoncesLock'>, config: Pick<KitConfig, 'lock'>): NonceLedger {
  return new NonceLedger({
    files: runtime.files,
    mutex: fileLockOf(runtime, paths.ownerProofNoncesLock, config.lock),
    clock: runtime.clock,
    path: paths.ownerProofNonces,
    graceMs: NONCE_GRACE_MS,
  });
}

/**
 * What a recorded owner proof is checked against at merge: this machine's host id and each nonce's state in the team's
 * ledger, read without spending it. Neither is read until the check asks, so a merge with the proof off reads neither.
 */
export function ownerProofReader(runtime: FileLockRuntime, paths: TeamPaths, config: Pick<KitConfig, 'lock'>): OwnerApprovalPorts {
  return {
    hostId: () => ownerProofHostId(runtime, paths),
    nonceOf: (nonce) => ownerProofLedger(runtime, paths, config).read(nonce),
  };
}

/**
 * Asks the owner's key to sign `act` now (proveAct), with this machine's host id under the kit home and the team's
 * nonce ledger. An `off` state answers at once, asking nothing, so an act runs as before the proof existed.
 */
export async function proveOwnerAct(runtime: OwnerProofRuntime, paths: TeamPaths, config: KitConfig, state: ProofState, act: OwnerAct): Promise<ProveOutcome> {
  if (state.kind === 'off') return { kind: 'off' };
  const hostId = await ownerProofHostId(runtime, paths);
  const ledger = ownerProofLedger(runtime, paths, config);
  const { proof } = config.owner;
  // stderr, so the command's own result line on stdout stays the only one there.
  const show = (shown: ShownAct): void => {
    for (const line of shownActLines(shown, proof.ttlSeconds)) runtime.out.stderr(line);
  };
  // The act id is proveAct's own random UUID: a proof record refuses any other form, which runtime.newId need not give.
  const deps = { state, adapter: runtime.ownerProof(proof.adapter), ledger, clock: runtime.clock, ttlSeconds: proof.ttlSeconds, show };
  return proveAct(deps, { binding: { ...act, hostId } });
}

/** An owner-only act that ran: when it was dated (just before the key was asked), its signed words and how it was proved. */
export interface RanOwnerAct {
  /** Epoch ms, as the clock reads it. */
  readonly at: number;
  readonly act: readonly string[];
  readonly outcome: Exclude<ProveOutcome, { readonly kind: 'refused' }>;
}

/**
 * Appends an act the owner's key signed to the team's owner-act log (T7521), once its change is written, so a later
 * reader can check the config still holds what the owner signed. The nonce ledger then keeps the act too, so a line
 * the log no longer holds shows; the line goes first, so a run that stops between the two never reads as a lost line.
 * An act run with the proof off has no proof to keep.
 */
export async function recordOwnerAct(
  runtime: FileLockRuntime,
  paths: Pick<TeamPaths, 'ownerActs' | 'ownerActsLock' | 'ownerProofNonces' | 'ownerProofNoncesLock'>,
  config: Pick<KitConfig, 'lock'>,
  ran: RanOwnerAct,
): Promise<void> {
  if (ran.outcome.kind !== 'proved') return;
  const { record } = ran.outcome;
  const log = new OwnerActLog({ files: runtime.files, mutex: fileLockOf(runtime, paths.ownerActsLock, config.lock) }, paths.ownerActs);
  await log.append({ at: new Date(ran.at).toISOString(), act: ran.act, ownerProof: record });
  await ownerProofLedger(runtime, paths, config).keep(record.challenge.nonce, { issuedAt: record.challenge.issuedAt, act: ran.act });
}

/**
 * What the owner reads just before the key's prompt (T4758 C6). The prompt itself is not known to name the act, so a
 * prompt the owner did not start here is one to decline.
 */
export function shownActLines(shown: ShownAct, ttlSeconds: number): readonly string[] {
  return [
    `the owner's key is asked to sign: teamrig ${shown.act.join(' ')}`,
    ...(shown.commit === null ? [] : [`  commit ${shown.commit}`]),
    `  code ${shown.code}, signable for ${ttlSeconds} s`,
    '  decline any key prompt you did not start here',
  ];
}

const TURNED_DOWN = {
  'no-pins': 'a key was enrolled but owner.proof.pins holds none now',
  'adapter-none': 'a key was enrolled but owner.proof.adapter is none now',
  'adapter-unavailable': "owner.proof.adapter's key cannot sign on this system now",
} as const;

/** Why the act was not proved, in words the owner reads; it stays in the decision queue either way. */
export function proveRefusalText(refusal: ProveRefusal): string {
  switch (refusal.kind) {
    case 'turned-down':
      return `the owner proof is turned down: ${TURNED_DOWN[refusal.why]}`;
    case 'adapter-changed':
      return `the owner proof is set for ${refusal.configured}, but this run has ${refusal.running}`;
    case 'key-unknown':
      return `no pinned owner key is named ${refusal.keyId}`;
    case 'key-ambiguous':
      return `several owner keys are pinned (${refusal.keyIds.join(', ')}) and the act names none to sign with`;
    case 'declined':
      return 'the owner declined the proof at the prompt';
    case 'unavailable':
      return `the owner's key could not sign: ${refusal.why}`;
    case 'not-verified':
      return `the owner's proof did not verify (${refusal.reason})`;
  }
}
