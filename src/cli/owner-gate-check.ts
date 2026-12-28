import type { SettingRow } from '../config/settings.ts';
import type { KitConfig, ServiceRoleConfig } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import type { OwnerApprovalPorts } from '../merge/owner-approval.ts';
import { ownerActChange } from '../owner-acts/claims.ts';
import { bySignedTime, ownerGateFindings, rolledBackTargets, targetsOf, type DatedChange } from '../owner-acts/gate-check.ts';
import { readOwnerActs, type OwnerActEntry, type OwnerActLine } from '../owner-acts/log.ts';
import { NonceLedgerError, type KeptNonce } from '../owner-proof/nonce-store.ts';
import type { PinnedKey } from '../owner-proof/pin.ts';
import { recordSignature } from '../owner-proof/record-bytes.ts';
import type { ProofState } from '../owner-proof/state.ts';
import { issuedNear, verifyRecordedProof } from '../owner-proof/verify.ts';
import { ownerProofLedger, ownerProofReader, proveRefusalText, teamProofState } from './owner-proof-act.ts';
import type { CliRuntime } from './runtime.ts';
import type { UnownedWarning } from './unowned.ts';

/** What the owner gate check reads; each read runs only once the proof is known to be on. */
export interface OwnerGateCheck {
  /** The team folder each act was signed for. */
  readonly team: string;
  /** The owner-act log's path, which a task may name to cover the warning about its lines. */
  readonly logPath: string;
  /** The nonce ledger's path, which a task may name to cover the warning that it cannot be read. */
  readonly ledgerPath: string;
  readonly state: () => Promise<ProofState>;
  /** The team's pinned owner keys: checking a signature needs only these, never the adapter that signs. */
  readonly pins: readonly PinnedKey[];
  readonly reads: OwnerApprovalPorts;
  readonly entries: () => Promise<readonly OwnerActEntry[]>;
  /** The acts the nonce ledger kept, each of which the log must still hold a line for. */
  readonly kept: () => Promise<readonly KeptNonce[]>;
  /** The schema's rows read against the team's file; undefined when the schema could not be read. */
  readonly rows: () => Promise<readonly SettingRow[] | undefined>;
  readonly roles: Readonly<Record<string, ServiceRoleConfig>>;
  /** Each connector's section of the config under its id. */
  readonly connectors: KitConfig['connectors'];
}

/** What every OWNER-GATE-UNPROVEN warning ends with: who decides it. */
const OWNER_CALL =
  "Only the owner's key sets an owner-gated key, a service role or a connector: the owner signs it again (config set, roles grant) or it is set back (a connector by connector remove).";

const SOURCE = 'the owner gate check [owner.proof]';

/** What the warning about missing acts ends with: the way back is the act itself, run again. */
const OWNER_REPEAT = "The owner runs each named change again (config set, roles grant, roles revoke, connector remove); one the config holds already is signed as it stands.";

function warning(target: string, text: string, names: readonly string[], call = OWNER_CALL): UnownedWarning {
  return { key: `owner-gate-unproven ${target}`, source: SOURCE, text: `OWNER-GATE-UNPROVEN ${text} ${call}`, names };
}

/** What one read of the owner gate finds: its warnings, and the targets the owner has yet to sign as the config holds them. */
interface OwnerGateReading {
  readonly warnings: readonly UnownedWarning[];
  /** Owner-settable key paths, service roles by role, holder or command, and connector sections, as gate-check.ts names them. */
  readonly targets: ReadonlySet<string>;
}

const NOTHING_UNPROVEN: OwnerGateReading = { warnings: [], targets: new Set() };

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

/** The log's lines read once: the acts that hold, why each other line counts for nothing, and every nonce a line names. */
interface CountedLines {
  readonly verified: readonly DatedChange[];
  readonly failed: readonly string[];
  readonly nonces: ReadonlySet<string>;
}

function lineWords(line: OwnerActLine, why: string): string {
  return `the ${line.act.slice(0, 2).join(' ')} at ${line.at} (${why})`;
}

/** The issue times more than one act carries. */
function sharedTimes(lines: readonly OwnerActLine[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { ownerProof } of lines) {
    const { issuedAt } = ownerProof.challenge;
    if (seen.has(issuedAt)) shared.add(issuedAt);
    seen.add(issuedAt);
  }
  return shared;
}

/**
 * Counts each signed act once, by its nonce, so a copied line adds nothing. Acts signed at one instant all fail:
 * nothing signed says which came last, and the order of the lines is not the owner's word.
 */
async function countLines(check: OwnerGateCheck): Promise<CountedLines> {
  const failed: string[] = [];
  const nonces = new Set<string>();
  const counted = new Set<string>();
  const held: OwnerActLine[] = [];
  for (const entry of await check.entries()) {
    if (entry.kind === 'unreadable') {
      failed.push(`line ${entry.number} (${entry.why})`);
      continue;
    }
    const { line } = entry;
    const { nonce } = line.ownerProof.challenge;
    nonces.add(nonce);
    const refusal = (await lineRefusal(check, line)) ?? (counted.has(nonce) ? 'a copy of an act counted already' : undefined);
    if (refusal !== undefined) {
      failed.push(lineWords(line, refusal));
      continue;
    }
    counted.add(nonce);
    held.push(line);
  }
  const shared = sharedTimes(held);
  const verified: DatedChange[] = [];
  for (const line of held) {
    const { issuedAt } = line.ownerProof.challenge;
    if (shared.has(issuedAt)) {
      failed.push(lineWords(line, 'signed at the same instant as another act, so neither is known to be the newest'));
      continue;
    }
    const change = ownerActChange(line.act);
    if (change !== undefined) verified.push({ issuedAt, change });
  }
  return { verified, failed, nonces };
}

/** The acts the ledger kept that no line of the log holds, and what they still decide. */
interface MissingActs {
  readonly targets: ReadonlySet<string>;
  readonly warnings: readonly UnownedWarning[];
}

/** An act the owner has signed past since decides nothing any more, so it is not told: that is how the warning clears. */
function missingActs(check: OwnerGateCheck, kept: readonly KeptNonce[], lines: CountedLines): MissingActs {
  const missing = kept.flatMap(({ nonce, issuedAt, act }) => {
    const change = lines.nonces.has(nonce) ? undefined : ownerActChange(act);
    return change === undefined ? [] : [{ issuedAt, act, change }];
  });
  const targets = rolledBackTargets(lines.verified, missing);
  if (targets.size === 0) return { targets, warnings: [] };
  const told = missing
    .filter(({ change }) => targetsOf(change).some((target) => targets.has(target)))
    .map(({ act, issuedAt }) => `${JSON.stringify(act.join(' '))} signed at ${issuedAt}`);
  const names = [...targets];
  const text = `${check.logPath} no longer holds acts the owner's key signed, which decide ${names.join(', ')}: ${told.join('; ')}.`;
  return { targets, warnings: [warning('acts', text, [check.logPath, ...names], OWNER_REPEAT)] };
}

async function readOwnerGate(check: OwnerGateCheck): Promise<OwnerGateReading> {
  const state = await check.state();
  if (state.kind === 'off') return NOTHING_UNPROVEN;
  // A key enrolled but no pin left (security T5908 G1) checks every line against none, so each fails; the cause is told once.
  const unpinned = state.kind === 'turned-down' && state.why === 'no-pins' ? [warning('proof', `no owner act can be checked: ${proveRefusalText({ kind: 'turned-down', why: state.why })}.`, ['owner.proof'])] : [];
  const lines = await countLines(check);
  const missing = missingActs(check, await check.kept(), lines);
  const failed =
    lines.failed.length === 0 ? [] : [warning('lines', `${check.logPath} holds acts whose owner proof does not hold, so their changes count for nothing: ${lines.failed.join('; ')}.`, [check.logPath])];
  const findings = ownerGateFindings({ changes: bySignedTime(lines.verified), rows: await check.rows(), roles: check.roles, connectors: check.connectors });
  return {
    warnings: [...unpinned, ...failed, ...missing.warnings, ...findings.map((finding) => warning(finding.target, `${finding.text}.`, [finding.target]))],
    targets: new Set([...missing.targets, ...findings.map((finding) => finding.target)]),
  };
}

/** {@link readOwnerGate}, with a ledger that cannot be read told as one warning: no act can be checked without it. */
async function ownerGateReading(check: OwnerGateCheck): Promise<OwnerGateReading> {
  try {
    return await readOwnerGate(check);
  } catch (error) {
    if (!(error instanceof NonceLedgerError)) throw error;
    return { ...NOTHING_UNPROVEN, warnings: [warning('ledger', `no owner act can be checked: ${error.message}.`, [check.ledgerPath])] };
  }
}

/**
 * OWNER-GATE-UNPROVEN (T7521), for `check`: while the team's owner proof is on, every owner-settable key and service
 * role grant the config holds must be what the newest act the owner's key signed left, and a connector section a
 * signed act removed must stay out (T7386), each line's proof checked
 * again here against its own words and this host, never trusted, since any process of the owner's user can edit the
 * config or the log. A line whose proof fails gives no change and is named in one warning, so a rotated key does not
 * warn once per line. The newest act is the one signed last, by the time its own signature covers, and each counts
 * once, so a copied or moved line changes nothing; an act the nonce ledger kept that the log no longer holds is named
 * while it still decides a target. A value set before the key was enrolled shows until the owner signs it. Off:
 * nothing to check. Turned down, the lines are still checked against the pinned keys, which need no adapter; with no
 * pin left, one more warning tells why every line fails. It is the owner's gate, no session's area, so the warnings go
 * to the lead. Reads only.
 */
export async function ownerGateWarnings(check: OwnerGateCheck): Promise<UnownedWarning[]> {
  return [...(await ownerGateReading(check)).warnings];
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
  return ownerGateWarnings(teamGateCheck(runtime, own, rows));
}

/**
 * The targets the owner has yet to sign as the team's config holds them, for a command that signs a value or a role
 * as it stands: what OWNER-GATE-UNPROVEN finds unaccounted for, and what an act missing from the log still decides.
 */
export async function teamUnsignedTargets(runtime: CliRuntime, own: GateTeam, rows: OwnerGateCheck['rows']): Promise<ReadonlySet<string>> {
  return (await ownerGateReading(teamGateCheck(runtime, own, rows))).targets;
}

function teamGateCheck(runtime: CliRuntime, own: GateTeam, rows: OwnerGateCheck['rows']): OwnerGateCheck {
  return {
    team: own.paths.team,
    logPath: own.paths.ownerActs,
    ledgerPath: own.paths.ownerProofNonces,
    state: () => teamProofState(runtime, own.paths, own.config),
    pins: own.config.owner.proof.pins,
    reads: ownerProofReader(runtime, own.paths, own.config),
    entries: async () => readOwnerActs((await runtime.files.read(own.paths.ownerActs)) ?? ''),
    kept: () => ownerProofLedger(runtime, own.paths, own.config).keptActs(),
    rows,
    roles: own.config.serviceRoles,
    connectors: own.config.connectors,
  };
}
