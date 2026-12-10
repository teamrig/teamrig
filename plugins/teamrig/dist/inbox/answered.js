import { MS_PER_MINUTE } from "../core/time.js";
import { ACTIVE_STATUSES } from "../register/model.js";
import { unansweredAsks } from "../register/tree.js";
import { postedAt, senderOf } from "./inbox.js";
import { namesTask } from "./task-lines.js";
/** The owners whose inboxes {@link answeredFlags} reads: those of active tasks with a decision or approval no answer met yet. */
export function askingOwners(tasks) {
    return [...new Set([...tasks].filter((task) => ACTIVE_STATUSES.includes(task.status) && unansweredAsks(task).length > 0).map((task) => task.owner))];
}
/**
 * ANSWERED? (T6311, T4325 option C): an active task with a decision or approval no answer met yet in the register
 * ({@link unansweredAsks}), whose waited-on party posted a line naming the task to the task owner's inbox since its
 * waits began (`waitsAt`, taken to the minute an inbox line is stamped with). The register is the one source of a
 * task's status and the inbox only a notice, so this flags and never moves the task: its owner reads the line and sets
 * the next status, or waits again when the line only says the answer is coming. One flag per task, on the newest such
 * line.
 */
export function answeredFlags(tasks, linesOf, zone) {
    return [...tasks].flatMap((task) => {
        const parties = new Set(unansweredAsks(task).map((ask) => ask.who));
        if (!ACTIVE_STATUSES.includes(task.status) || parties.size === 0) {
            return [];
        }
        const since = Math.floor(Date.parse(task.waitsAt) / MS_PER_MINUTE) * MS_PER_MINUTE;
        const answer = linesOf(task.owner)
            .flatMap((line) => {
            const who = senderOf(line);
            const at = postedAt(line);
            return who !== undefined && at !== undefined && parties.has(who) && at.getTime() >= since && namesTask(line, task.id) ? [{ who, at }] : [];
        })
            .reduce((newest, line) => (newest === undefined || line.at >= newest.at ? line : newest), undefined);
        return answer === undefined
            ? []
            : [{ kind: 'ANSWERED?', task, detail: `${answer.who} posted a line naming it ${zone.shortMinute(answer.at)}: read it (show ${task.id}), then set its next status or wait again` }];
    });
}
