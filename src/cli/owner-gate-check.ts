import type { SettingRow } from '../config/settings.ts';
import type { KitConfig, ServiceRoleConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import type { OwnerApprovalPorts } from '../merge/owner-approval.ts';
import { ownerActChange, type OwnerActChange } from '../owner-acts/claims.ts';
import { ownerGateFindings } from '../owner-acts/gate-check.ts';
import { readOwnerActs, type OwnerActEntry, type OwnerActLine } from '../owner-acts/log.ts';
import type { PinnedKey } from '../owner-proof/pin.ts';
import { recordSignature } from '../owner-proof/record-bytes.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { issuedNear, verifyRecordedProof } from '../owner-proof/verify.ts';
import { ownerProofReader, proveRefusalText, teamProofState } from './owner-proof-act.ts';
import type { CliRuntime } from './runtime.ts';
import type { UnownedWarning } from './unowned.ts';

/** What the owner gate check reads; each read runs only once the proof is known to be on. */
export interface OwnerGateCheck {
  /** The team folder each act was signed for. */
  readonly team: string;
  /** The owner-act log's path, which a task may name to cover the warning about its lines. */
  readonly logPath: string;
  readonly state: () => Promise<ProofState>;
  /** The team's pinned owner keys: checking a signature needs only these, never the adapter that signs. */
  readonly pins: readonly PinnedKey[];
  readonly reads: OwnerApprovalPorts;
  readonly entries: () => Promise<readonly OwnerActEntry[]>;
  /** The schema's rows read against the team's file; undefined when the schema could not be read. */
  readonly rows: () => Promise<readonly SettingRow[] | undefined>;
  readonly roles: Readonly<Record<string, ServiceRoleConfig>>;
}

/** What every OWNER-GATE-UNPROVEN warning ends with: who decides it. */
const OWNER_CALL = "Only the owner's key sets an owner-gated key or a service role: the owner signs it again (config set, roles grant) or it is set back.";

const SOURCE = 'the owner gate check [owner.proof]';

function warning(target: string, text: string, names: readonly string[]): UnownedWarning {
  return { key: ownerGateKey(target), source: SOURCE, text: `OWNER-GATE-UNPROVEN ${text} ${OWNER_CALL}`, names };
}

/** The key of the warning for one target: an owner-settable key's path, or a service role's holder or command. */
export function ownerGateKey(target: string): string {
  return `owner-gate-unproven ${target}`;
}

/** Why a line's proof does not hold for the words and time on its line, or undefined when it does. */
async function lineRefusal(check: OwnerGateCheck, line: OwnerActLine): Promise<string | undefined> {
  const { ownerProof } = line;
  const { challenge } = ownerProof;
  const verdict = verifyRecordedProof({
    challenge,
    signature: recordSignature(ownerProof),
    pins: check.pins,
    expected: { team: check.team, hostId: await check.reads.hostId(), act: line.act, commit: null, cardDigest: null },
    nonce: await check.reads.nonceOf(challenge.nonce),
    actId: ownerProof.actId,
  });
  if (!verdict.ok) return verdict.reason;
  return issuedNear(line.at, challenge.issuedAt) ? undefined : `issued at ${challenge.issuedAt}, not when the line was written`;
}

/**
 * OWNER-GATE-UNPROVEN (T7521), for `check`: while the team's owner proof is on, every owner-settable key and service
 * role grant the config holds must be what the newest act the owner's key signed left, each line's proof checked
 * again here against its own words and this host, never trusted, since any process of the owner's user can edit the
 * config or append a line. A line whose proof fails gives no change and is named in one warning, so a rotated key does
 * not warn once per line. A value set before the key was enrolled shows until the owner signs it. Off: nothing to
 * check. Turned down, the lines are still checked against the pinned keys, which need no adapter; with no pin left,
 * one more warning tells why every line fails. It is the owner's gate, no session's area, so the warnings go to the
 * lead. Reads only.
 */
export async function ownerGateWarnings(check: OwnerGateCheck): Promise<UnownedWarning[]> {
  const state = await check.state();
  if (state.kind === 'off') return [];
  // A key enrolled but no pin left (security T5908 G1) checks every line against none, so each fails; the cause is told once.
  const unpinned = state.kind === 'turned-down' && state.why === 'no-pins' ? [warning('proof', `no owner act can be checked: ${proveRefusalText({ kind: 'turned-down', why: state.why })}.`, ['owner.proof'])] : [];
  const changes: OwnerActChange[] = [];
  const failed: string[] = [];
  for (const entry of await check.entries()) {
    if (entry.kind === 'unreadable') {
      failed.push(`line ${entry.number} (${entry.why})`);
      continue;
    }
    const refusal = await lineRefusal(check, entry.line);
    if (refusal !== undefined) {
      failed.push(`the ${entry.line.act.slice(0, 2).join(' ')} at ${entry.line.at} (${refusal})`);
      continue;
    }
    const change = ownerActChange(entry.line.act);
    if (change !== undefined) changes.push(change);
  }
  const lines = failed.length === 0 ? [] : [warning('lines', `${check.logPath} holds acts whose owner proof does not hold, so their changes count for nothing: ${failed.join('; ')}.`, [check.logPath])];
  const findings = ownerGateFindings({ changes, rows: await check.rows(), roles: check.roles });
  return [...unpinned, ...lines, ...findings.map((finding) => warning(finding.target, `${finding.text}.`, [finding.target]))];
}

/** The team whose owner gate is read: its paths and parsed config. */
export interface GateTeam {
  readonly paths: TeamPaths;
  readonly config: KitConfig;
}

/**
 * {@link ownerGateWarnings} over the team's own files: its owner-act log and its service roles, with the config file's
 * rows from `rows`, which the caller reads as it already does (`check` from the schema, `config set` from its own read).
 */
export function teamOwnerGateWarnings(runtime: CliRuntime, own: GateTeam, rows: OwnerGateCheck['rows']): Promise<UnownedWarning[]> {
  return ownerGateWarnings({
    team: own.paths.team,
    logPath: own.paths.ownerActs,
    state: () => teamProofState(runtime, own.paths, own.config),
    pins: own.config.owner.proof.pins,
    reads: ownerProofReader(runtime, own.paths, own.config),
    entries: async () => readOwnerActs((await runtime.files.read(own.paths.ownerActs)) ?? ''),
    rows,
    roles: own.config.serviceRoles,
  });
}
