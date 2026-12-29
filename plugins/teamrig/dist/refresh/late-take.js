import { errorMessage } from "../core/guards.js";
import { KIT_NAME } from "../core/home.js";
import { decideStart, wakePromptOf } from "./decide.js";
/**
 * Takes the refresh of a session whose /clear ran when its SessionStart hook did not take it in time (#2999): on a
 * loaded host that hook can run past its time limit, which leaves the state `ready` on the old transcript, and the
 * fresh session idle. It makes the same change as `hook session-start`'s take, under the team's refresh settings: the
 * state becomes `refreshed` and the lead's request is cleared. Both late takers, `hook refresh-wake` and the restart's
 * runner, come here, and of two that find the refresh untaken only the first takes it, through the store's claim: the
 * other gets undefined, as does any caller once the refresh is not `ready` (taken already, or none). Returns the prompt
 * that wakes the session, with the host's own line on reading a file before an edit (`readBeforeEdit`, undefined on a
 * host with no such rule), which the start note the session never got would have held; the rest of that note, when
 * there is any, is written beside the handover and the prompt names it.
 */
export async function takeLate(store, id, now, settings, noteOf, readBeforeEdit) {
    const seen = await store.state(id);
    if (seen?.phase !== 'ready') {
        return undefined;
    }
    if (!(await store.claimLateTake(id, seen.at))) {
        return undefined;
    }
    try {
        // Read again under the claim: a taker that finished before this one claimed has moved the state on.
        const state = await store.state(id);
        const decision = decideStart(state, 'cleared', settings, store.handoverPath(id), now, readBeforeEdit);
        if (state?.phase !== 'ready' || state.at !== seen.at || decision.kind !== 'inject') {
            return undefined;
        }
        await store.setState(id, decision.state);
        await store.clearRequest(id);
        const wake = wakePromptOf(decision.state, store.handoverPath(id), now);
        if (wake === undefined) {
            return undefined;
        }
        return await withLateNote(store, id, readBeforeEdit === undefined ? wake : `${wake} ${readBeforeEdit}`, state, noteOf);
    }
    finally {
        await store.releaseLateTake(id, seen.at);
    }
}
/** The wake prompt, naming the note's file when there are lines to give; the refresh is taken, so a failure is said in it, never thrown. */
async function withLateNote(store, id, prompt, ready, noteOf) {
    try {
        const lines = await noteOf(ready);
        if (lines.length === 0) {
            return prompt;
        }
        await store.setLateNote(id, lines);
        return `${prompt} Your SessionStart hook ran out of time, so the rest of its note is in ${store.lateNotePath(id)}: read it after your handover.`;
    }
    catch (error) {
        return `${prompt} ${KIT_NAME} could not give the rest of your start note (${errorMessage(error)}): check CronList and your inbox against your handover.`;
    }
}
