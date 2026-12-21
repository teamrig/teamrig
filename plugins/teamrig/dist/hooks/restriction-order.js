/** Sandboxes from strictest to loosest: where a session's commands may write. */
const SANDBOX_RANK = {
    'read-only': 0,
    'workspace-write': 1,
    none: 2,
};
/** The tier `word` sits in, strictest 0; undefined when no tier holds it. An array search never reads a prototype. */
function approvalRankOf(word, order) {
    const rank = order.findIndex((tier) => tier.includes(word));
    return rank === -1 ? undefined : rank;
}
function callerSandboxRank(sandbox) {
    return sandbox === 'external' ? undefined : SANDBOX_RANK[sandbox];
}
/** Why the sandbox part is looser than the caller's or cannot be ranked; undefined when it is no looser. */
function sandboxProblem(target, caller) {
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
function approvalProblem(target, caller, order) {
    const callerRank = approvalRankOf(caller, order);
    if (callerRank === undefined) {
        return `the caller's approval ${caller} is not one teamrig can rank`;
    }
    if (target === undefined) {
        return "its approval is left to the AI CLI's own config, which open.restriction does not pin";
    }
    const targetRank = approvalRankOf(target, order);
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
function callerNetwork(caller) {
    return caller.sandbox === 'none' || caller.network === true;
}
/**
 * Whether the target's commands reach the network: none reaches it and read-only does not, whatever the key says;
 * under workspace-write it is `open.restriction.network`, undefined when that is left to the AI CLI's own config.
 */
function targetNetwork(target) {
    if (target.sandbox === 'none') {
        return true;
    }
    return target.sandbox === 'read-only' ? false : target.network;
}
/** Why the network part could be looser than the caller's; undefined when it is no looser. */
function networkProblem(target, caller) {
    if (callerNetwork(caller)) {
        return undefined;
    }
    const network = targetNetwork(target);
    if (network === undefined) {
        return "its network is left to the AI CLI's own config, which open.restriction.network does not pin, and the caller's network is off";
    }
    return network ? "its network on is looser than the caller's off" : undefined;
}
/**
 * The caller's sandbox, approval and network as a new team's `open.restriction` (security verdict T6079 E2): a team
 * the writer makes starts its sessions under its maker's own restriction, never looser by construction. A caller the
 * order cannot rank, in an outside sandbox or under an approval word off the table, is refused, so the keys are never
 * written unset. The network is pinned only under workspace-write, the one sandbox that reads it, so a host that pins
 * no network still takes a read-only or unsandboxed team; a network the host does not say of is pinned off. `order` is
 * the caller's host's approval order.
 */
export function pinnedRestrictionOf(caller, order) {
    const { sandbox, approval } = caller;
    if (sandbox === 'external') {
        return { ok: false, problem: 'the caller runs in a sandbox outside the AI CLI, which teamrig cannot rank or pass on' };
    }
    if (approvalRankOf(approval, order) === undefined) {
        return { ok: false, problem: `the caller's approval ${approval} is not one teamrig can rank` };
    }
    return { ok: true, restriction: { sandbox, approval, ...(sandbox === 'workspace-write' ? { network: callerNetwork(caller) } : {}) } };
}
/**
 * Why a session starting under `target` would run looser than the `caller`, or could not be ranked against it, in
 * words for the refusal; undefined when every part is at least as strict as the caller's. `order` is the approval
 * order of the host both run on: the writer starts a session on its caller's own host.
 */
export function looserThan(target, caller, order) {
    return sandboxProblem(target.sandbox, caller.sandbox) ?? approvalProblem(target.approval, caller.approval, order) ?? networkProblem(target, caller);
}
