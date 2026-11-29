import type { LaunchRestriction, LaunchSandbox } from '../config/types.ts';
import type { SandboxKind, SessionRestriction } from '../ports/host/index.ts';

/**
 * The fixed order the sandbox writer holds a session it starts to (T6012, security verdict T6079 E3): a session a
 * sandboxed caller opens, hires or makes a team for never runs looser than the caller itself. Every part is ranked
 * in code, and anything the order cannot rank (a word off the table, a pair of equal rank, a part left to the host's
 * own config, an outside sandbox) is refused, so a gap in the order fails closed.
 */

/** Sandboxes from strictest to loosest: where a session's commands may write. */
const SANDBOX_RANK: Readonly<Record<LaunchSandbox, number>> = {
  'read-only': 0,
  'workspace-write': 1,
  none: 2,
};

/**
 * Approval words from strictest to loosest: `untrusted` asks before most steps, `never` asks before none. The two
 * middle words share a rank, as neither asks before every step the other does, so the pair is never ranked.
 */
const APPROVAL_RANK: Readonly<Record<string, number>> = {
  untrusted: 0,
  'on-request': 1,
  'on-failure': 1,
  never: 2,
};

function approvalRankOf(word: string): number | undefined {
  // By its own keys only, so a word such as `constructor` never reads the object's prototype.
  return Object.entries(APPROVAL_RANK).find(([key]) => key === word)?.[1];
}

function callerSandboxRank(sandbox: SandboxKind): number | undefined {
  return sandbox === 'external' ? undefined : SANDBOX_RANK[sandbox];
}

/** Why the sandbox part is looser than the caller's or cannot be ranked; undefined when it is no looser. */
function sandboxProblem(target: LaunchSandbox | undefined, caller: SandboxKind): string | undefined {
  const callerRank = callerSandboxRank(caller);
  if (callerRank === undefined) {
    return 'the caller runs in a sandbox outside the AI CLI, which teamrig cannot rank';
  }
  if (target === undefined) {
    return "its sandbox is left to the AI CLI's own config, which open.restriction does not pin";
  }
  return SANDBOX_RANK[target] > callerRank ? `its sandbox ${target} is looser than the caller's ${caller}` : undefined;
}

/** Why the approval part is looser than the caller's or cannot be ranked; undefined when it is no looser. */
function approvalProblem(target: string | undefined, caller: string): string | undefined {
  const callerRank = approvalRankOf(caller);
  if (callerRank === undefined) {
    return `the caller's approval ${caller} is not one teamrig can rank`;
  }
  if (target === undefined) {
    return "its approval is left to the AI CLI's own config, which open.restriction does not pin";
  }
  const targetRank = approvalRankOf(target);
  if (targetRank === undefined) {
    return `its approval ${target} is not one teamrig can rank`;
  }
  if (targetRank > callerRank) {
    return `its approval ${target} is looser than the caller's ${caller}`;
  }
  return targetRank === callerRank && target !== caller ? `its approval ${target} and the caller's ${caller} cannot be ranked against each other` : undefined;
}

/**
 * Whether the caller's commands reach the network: a caller with no sandbox of the host reaches it whatever the host
 * says, and one the host does not say of counts as off, so the order fails closed.
 */
function callerNetwork(caller: SessionRestriction): boolean {
  return caller.sandbox === 'none' || caller.network === true;
}

/**
 * Whether the target's commands reach the network: none reaches it and read-only does not, whatever the key says;
 * under workspace-write it is `open.restriction.network`, undefined when that is left to the AI CLI's own config.
 */
function targetNetwork(target: LaunchRestriction): boolean | undefined {
  if (target.sandbox === 'none') {
    return true;
  }
  return target.sandbox === 'read-only' ? false : target.network;
}

/** Why the network part could be looser than the caller's; undefined when it is no looser. */
function networkProblem(target: LaunchRestriction, caller: SessionRestriction): string | undefined {
  if (callerNetwork(caller)) {
    return undefined;
  }
  const network = targetNetwork(target);
  if (network === undefined) {
    return "its network is left to the AI CLI's own config, which open.restriction.network does not pin, and the caller's network is off";
  }
  return network ? "its network on is looser than the caller's off" : undefined;
}

/** A restriction whose sandbox and approval are set, and whose network is set where its sandbox reads it. */
type PinnedParts = Required<Pick<LaunchRestriction, 'sandbox' | 'approval'>> & Pick<LaunchRestriction, 'network'>;

/** The caller's own restriction as `open.restriction` holds it, or why the order cannot rank it. */
export type PinnedRestriction = { readonly ok: true; readonly restriction: PinnedParts } | { readonly ok: false; readonly problem: string };

/**
 * The caller's sandbox, approval and network as a new team's `open.restriction` (security verdict T6079 E2): a team
 * the writer makes starts its sessions under its maker's own restriction, never looser by construction. A caller the
 * order cannot rank, in an outside sandbox or under an approval word off the table, is refused, so the keys are never
 * written unset. The network is pinned only under workspace-write, the one sandbox that reads it, so a host that pins
 * no network still takes a read-only or unsandboxed team; a network the host does not say of is pinned off.
 */
export function pinnedRestrictionOf(caller: SessionRestriction): PinnedRestriction {
  const { sandbox, approval } = caller;
  if (sandbox === 'external') {
    return { ok: false, problem: 'the caller runs in a sandbox outside the AI CLI, which teamrig cannot rank or pass on' };
  }
  if (approvalRankOf(approval) === undefined) {
    return { ok: false, problem: `the caller's approval ${approval} is not one teamrig can rank` };
  }
  return { ok: true, restriction: { sandbox, approval, ...(sandbox === 'workspace-write' ? { network: callerNetwork(caller) } : {}) } };
}

/**
 * Why a session starting under `target` would run looser than the `caller`, or could not be ranked against it, in
 * words for the refusal; undefined when every part is at least as strict as the caller's.
 */
export function looserThan(target: LaunchRestriction, caller: SessionRestriction): string | undefined {
  return sandboxProblem(target.sandbox, caller.sandbox) ?? approvalProblem(target.approval, caller.approval) ?? networkProblem(target, caller);
}
