import { activeRush } from "../budget/burst-record.js";
import { BurstLog } from "../budget/burst-log.js";
import { errorMessage } from "../core/guards.js";
import { WakeAsks } from "./asks.js";
/** The goal of the rush in force whose work the task is, if any. Pure. */
export function rushGoalOf(goal, task) {
    return goal !== undefined && task.goals.includes(goal) ? goal : undefined;
}
/**
 * Posts the wake ask for a routed line when the task is goal work of its team's rush in force. A line on other work,
 * no rush, or a receiver's team with wakes off posts nothing; an ask that cannot be posted is returned, never thrown,
 * since its line is posted already.
 */
export async function wakeForRush(team, target, task, line) {
    if (!target.wakeEnabled) {
        return { kind: 'none' };
    }
    const rush = activeRush((await new BurstLog(team.files, team.bursts).read()).records, line.at, undefined);
    const goal = rushGoalOf(rush?.goal, task);
    if (goal === undefined) {
        return { kind: 'none' };
    }
    try {
        await new WakeAsks(team.files, target.wakeAsks).post(line.to, { from: line.from, text: line.text, at: line.at });
    }
    catch (error) {
        return { kind: 'failed', goal, error: errorMessage(error) };
    }
    return { kind: 'woken', goal };
}
/** The stderr line a rush wake prints for `shown`, the receiver as the setter names it; undefined when none. */
export function rushWakeNote(wake, shown, id) {
    switch (wake.kind) {
        case 'none':
            return undefined;
        case 'woken':
            return `NOTE ${shown} is woken at once for ${id}: rush on ${wake.goal}`;
        case 'failed':
            return `WARN ${shown}'s wake for ${id} (rush on ${wake.goal}) could not be asked (${wake.error}): its line is posted; wake it with --wake now`;
    }
}
