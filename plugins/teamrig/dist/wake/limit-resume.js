import { KIT_NAME } from "../core/home.js";
import { costText } from "./decide.js";
/** `the limit reset at 18:00`, or `an hour has passed` when the reset was not known. */
function resetText(resume, zone) {
    return resume.resetAt === undefined ? 'an hour has passed' : `the limit reset at ${zone.clock(new Date(resume.resetAt))}`;
}
/**
 * The prompt that sends the tab on: the limit and when its turn stopped on the team's clock, the reset, and what it
 * costs. A turn a wake had started stopped before its work block began, so the prompt names the start too.
 */
export function limitResumePrompt(session, resume, cost, zone) {
    return (`Your last turn stopped on the usage limit (${resume.code}) at ${zone.clock(new Date(resume.failAt))}, and ${resetText(resume, zone)}. ` +
        `Go on with that turn's work (if a wake started it: \`${KIT_NAME} start --session ${session}\`). ` +
        `This resume costs ${costText(cost)}.`);
}
/** The person's toast: the tab's turn sent on after the usage limit reset, and what it costs. */
export function limitResumeToast(resume, cost) {
    return `${KIT_NAME} resumed this tab's turn that stopped on the usage limit (${resume.code}) (${costText(cost)})`;
}
