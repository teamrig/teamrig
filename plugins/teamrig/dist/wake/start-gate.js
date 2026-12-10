import { wipHold } from "../register/wip.js";
/**
 * True when the WIP rule lets `task` start now, as `set --status in-progress` judges it. `waitedOn` holds the tasks
 * another session waits on (`waitedOnByOthers`): they start past their class's spent share, as an answer waited on is
 * never held for budget (T6455).
 */
export function startsNow(task, tasks, context, gate, waitedOn) {
    const { focus, ownerSource, spentClasses, goals } = gate;
    return wipHold({ task, status: 'in-progress', spentClasses, waitedOn, ...(goals === undefined ? {} : { goals }) }, tasks.values(), context, focus, ownerSource) === undefined;
}
