import { refusalOf } from "../ports/host/index.js";
/** The hook events whose refusal stops one tool call, the only ones the security reviewer judges. */
export const REFUSAL_EVENTS = ['tool-start', 'permission-prompt'];
function isRefusalEvent(on) {
    return REFUSAL_EVENTS.some((event) => event === on);
}
/**
 * The refusal of a tool call in a hook's reply to the event `on`: a deny or a block before the call ran or at its
 * permission prompt. An allow, a rewrite, added context and a refusal on any other event give undefined: a stop's
 * block only holds the turn, and a prompt blocked for a secret must never travel to another inbox.
 */
export function callRefusalOf(on, reply) {
    const refusal = refusalOf(reply.verdict);
    if (refusal === undefined || !isRefusalEvent(on)) {
        return undefined;
    }
    const reached = refusal.reached?.filter((item) => item.trim() !== '');
    return { event: on, reason: refusal.reason, ...(reached === undefined || reached.length === 0 ? {} : { reached }) };
}
