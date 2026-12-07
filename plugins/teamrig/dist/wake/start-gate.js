import { wipHold } from "../register/wip.js";
/** True when the WIP rule lets `task` start now, as `set --status in-progress` judges it. */
export function startsNow(task, tasks, context, gate) {
    const { focus, ownerSource, spentClasses, goals } = gate;
    return wipHold({ task, status: 'in-progress', spentClasses, ...(goals === undefined ? {} : { goals }) }, tasks.values(), context, focus, ownerSource) === undefined;
}
