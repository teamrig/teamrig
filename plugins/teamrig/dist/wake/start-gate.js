import { budgetExemptTasks } from "../register/waited-on.js";
import { waitContext } from "../register/waits.js";
import { wipHold } from "../register/wip.js";
/**
 * True when the WIP rule lets `task` start now, as `set --status in-progress` judges it. `budgetExempt` holds the
 * tasks no budget hold keeps waiting (`budgetExemptTasks`): a waited-on answer (T6455), an exempted task or an outside
 * pull request's work (T7170) starts past its class's spent share.
 */
export function startsNow(task, tasks, context, gate, budgetExempt) {
    const { focus, ownerSource, spentClasses, goals } = gate;
    return wipHold({ task, status: 'in-progress', spentClasses, budgetExempt, ...(goals === undefined ? {} : { goals }) }, tasks.values(), context, focus, ownerSource) === undefined;
}
/**
 * The tasks of `startable` the WIP rule lets start now (`startsNow`), in their order: what every wake, push and restart
 * that names work to start keeps of it, so none names work the rule refuses at its start (T6534, T6549).
 */
export function startableUnderGate(startable, tasks, elsewhere, now, zone, gate) {
    const context = waitContext(tasks, new Date(now), zone, elsewhere);
    const budgetExempt = budgetExemptTasks(tasks, elsewhere);
    return startable.filter((task) => startsNow(task, tasks, context, gate, budgetExempt));
}
