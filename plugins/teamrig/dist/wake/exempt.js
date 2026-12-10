import { waitedOnByOthers } from "../register/waited-on.js";
/**
 * The exemption a session's rest leaves, up to `configured`: undefined unless the rest yields (held by the daily cap
 * or a plain cut, never a stop, a short day's pause or quiet hours), as only those holds give way to a waited-on task.
 */
export function restExemptionOf(rest, configured, tasks, elsewhere) {
    if (!rest.held || rest.yields !== true || rest.quiet) {
        return undefined;
    }
    let waited;
    return {
        upTo: configured,
        isExempt: (task) => {
            if (task.exempt !== null) {
                return true;
            }
            waited ??= waitedOnByOthers(tasks, elsewhere);
            return waited.has(task.id);
        },
    };
}
/** True when `exemption` lets `task` past a rest's priority cap. */
export function isExemptFromRest(task, exemption) {
    return exemption !== undefined && task.priority <= exemption.upTo && exemption.isExempt(task);
}
