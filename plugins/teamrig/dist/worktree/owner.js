import { branchTaskOf } from "./branch-task.js";
/** Undefined when the caller may remove the worktree; else why not, naming who may. */
export function removalRefusal({ caller, branch, mergedInto, ownerOf, tree }) {
    if (caller === tree.lead || (branch === undefined && mergedInto !== undefined)) {
        return undefined;
    }
    const task = branchTaskOf(branch);
    const owner = task === undefined ? undefined : ownerOf(task);
    if (owner === caller || (owner !== undefined && tree.leads(caller, owner))) {
        return undefined;
    }
    const leadAlone = `so only the lead (${tree.lead}) removes it`;
    if (branch === undefined) {
        return `the worktree is on no branch, and git does not show every commit of its HEAD on the default branch (as of the last fetch), ${leadAlone}: if it merged, fetch and run this again`;
    }
    if (task === undefined || owner === undefined) {
        const named = task === undefined ? 'names no task (t<id>-<name>, or a part starting t<id>-)' : `names ${task}, which the register lacks`;
        return `the worktree's branch ${branch} ${named}, ${leadAlone}`;
    }
    const may = [owner, ...tree.chainOf(owner)];
    if (!may.includes(tree.lead)) {
        may.push(tree.lead);
    }
    return `the worktree's branch ${branch} is ${task}'s, which ${owner} owns: only ${may.join(' or ')} removes it`;
}
