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
