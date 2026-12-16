/** A shipped change is verifying until its proof exists, and the merge flow sets it so only after the merge. */
const LANDED_STATUSES = new Set(['verifying', 'done']);
/** The steps that wait on their own task's after-links unless told otherwise: those that move a main branch. */
const LINKED_KINDS = new Set(['merge', 'ship']);
/**
 * Whether a task has landed: verifying or done, or merged since its status last changed. A merge counts only from
 * then on, so a task shipped in parts, set back to work after its first part merged, waits for the next part's merge.
 */
export function isLanded(task, mergedAt) {
    return LANDED_STATUSES.has(task.status) || (mergedAt !== undefined && Date.parse(mergedAt) >= Date.parse(task.statusAt));
}
/**
 * The tasks a step follows when `--after` names none: a merge or ship step follows its own task's after-links while
 * `delivery.queue.waitOnAfter` is on; any other step follows none.
 */
export function defaultFollows(kind, task, waitOnAfter) {
    return waitOnAfter && LINKED_KINDS.has(kind) && task !== undefined ? task.after : [];
}
/**
 * A cycle of after-links reachable from the step through tasks not landed, as the ids along it, the first repeated
 * last; undefined when there is none. Such a cycle never ends by itself: each task in it waits on the next.
 */
function cycleOf(look, follows) {
    const start = look.own ?? '';
    const done = new Set();
    const path = [];
    const nextOf = (id) => {
        if (id === start) {
            return follows;
        }
        const task = look.task(id);
        return task === undefined || task.status === 'dropped' || isLanded(task, look.mergedAt(id)) ? [] : task.after;
    };
    const visit = (id) => {
        const at = path.indexOf(id);
        if (at >= 0) {
            return [...path.slice(at), id];
        }
        if (done.has(id)) {
            return undefined;
        }
        path.push(id);
        for (const next of nextOf(id)) {
            const cycle = visit(look.task(next)?.id ?? next);
            if (cycle !== undefined) {
                return cycle;
            }
        }
        path.pop();
        done.add(id);
        return undefined;
    };
    return visit(start);
}
/**
 * Whether the step may join the line: `go` once every task it follows has landed; `wait` while one has not, naming
 * each with its status; `refuse` for an id the team does not hold (never read as landed, so a typo cannot start the
 * step early), a followed task that was dropped, or a cycle of after-links, which no wait would end.
 */
export function followReadiness(look) {
    const follows = [...new Set(look.follows)].filter((id) => id !== look.own);
    const tasks = [];
    for (const id of follows) {
        const task = look.task(id);
        if (task === undefined) {
            return { kind: 'refuse', reason: `${id} is no task of team ${look.team}` };
        }
        if (task.status === 'dropped') {
            return { kind: 'refuse', reason: `${task.id} was dropped` };
        }
        tasks.push(task);
    }
    const cycle = cycleOf(look, tasks.map((task) => task.id));
    if (cycle !== undefined) {
        return { kind: 'refuse', reason: `its after-links run in a cycle (${cycle.join(' after ')}), so no task in it lands first: drop one of them` };
    }
    const pending = tasks.filter((task) => !isLanded(task, look.mergedAt(task.id))).map(({ id, status }) => ({ id, status }));
    if (pending.length === 0) {
        return { kind: 'go' };
    }
    return { kind: 'wait', reason: `waiting on ${pending.map(({ id, status }) => `${id} (${status})`).join(', ')} to land, not yet in line`, pending };
}
