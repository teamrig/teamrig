import { roleHolderOf } from "../config/roster.js";
import { KIT_NAME } from "../core/home.js";
import { formatUtcDay } from "../core/time.js";
import { isStackCheckDue, nextDueDay } from "./stack-check.js";
/**
 * Who runs a team's stack check: its own security reviewer, else its lead. A child team that leaves the reviewer's role
 * to a team above it (`<team>/<id>`) checks its own stack under its own lead, who runs it or hands it on, since the
 * reviewer above reads a different team's `check`.
 */
export function stackCheckHolder(roles, team) {
    const reviewer = roleHolderOf(roles, 'securityReviewer', team);
    return reviewer === undefined || reviewer.team !== team ? roles.lead : reviewer.id;
}
/** STACK-CHECK-DUE on the holder once `everyDays` passed since the last recorded run, or at once when none was recorded. */
export function stackCheckFlag(input) {
    const { holder, everyDays, last, now } = input;
    const due = nextDueDay(last, everyDays, now);
    if (due === undefined || !isStackCheckDue(last, everyDays, now)) {
        return undefined;
    }
    const detail = last === undefined ? 'no run recorded yet' : `last run ${formatUtcDay(new Date(last.at))}, due ${due}`;
    const action = `run the security skill's Monthly stack check, then record it (${KIT_NAME} stack-check --done --findings <T<id>,...|none>)`;
    return { kind: 'STACK-CHECK-DUE', session: holder, detail, action };
}
