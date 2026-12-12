import { importedTasks, linkedRefs, planSync } from "./plan.js";
/** `read`, run at most once however many places of a sync ask for it. */
export function historyOnce(read) {
    let tasks;
    return () => {
        tasks ??= read().then((all) => [...all]);
        return tasks;
    };
}
/**
 * The holders a sync plans one place with. A compaction retires a task done or dropped long ago from the working set
 * (compaction.ts), while its issue may still be open on the tracker: matched on the working set alone, that issue reads
 * as one with no task, and the sync adds it again. So each ref the working set's plan would add is looked up in the
 * history, which is read only then: a sync adding nothing reads the working set alone. The archived task holding such
 * a ref goes to planSync, which holds the issue while the tracker has not changed it since that task's last change,
 * and adds it again, naming that task, once it has: a retired task cannot be changed (only the working set's can), so
 * a reopened or commented issue needs a task in the working set to reach anyone.
 */
export async function syncHolders(issues, working, rules, tracker, history) {
    const source = tracker.source;
    const imported = importedTasks(working, source);
    const linked = linkedRefs(working);
    const adds = new Set(planSync(issues, imported, rules, tracker, linked).steps.flatMap((step) => (step.kind === 'add' ? [step.ref] : [])));
    if (adds.size === 0) {
        return { imported, linked, archived: new Map() };
    }
    return { imported, linked, archived: latestHolders(await history(), source, adds) };
}
/**
 * For each of `refs`, the task changed last of those holding it: an import of `source`, or a team task linking it
 * (linkedRefs). An issue imported once and later linked by a team task is judged by whichever the team touched last.
 */
function latestHolders(ever, source, refs) {
    const holders = new Map();
    for (const task of ever) {
        if (task.ref === null || !refs.has(task.ref) || (task.source !== source && !linkedRefs([task]).has(task.ref))) {
            continue;
        }
        const held = holders.get(task.ref);
        if (held === undefined || Date.parse(task.updatedAt) > Date.parse(held.updatedAt)) {
            holders.set(task.ref, task);
        }
    }
    return holders;
}
