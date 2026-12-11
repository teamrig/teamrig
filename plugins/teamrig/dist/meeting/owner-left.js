import { KIT_NAME } from "../core/home.js";
import { isHostSessionId } from "../core/host-session.js";
import { MS_PER_MINUTE } from "../core/time.js";
import { RestoreRegistry, restoreSessionsDir } from "../restore/registry.js";
/**
 * When the owner last prompted in the meeting's tab: the latest stamp of any tab the meeting's session ran in (a
 * context refresh or a reopen in a fresh host session is the same meeting tab), and of the caller's own tab
 * when it is that session, though its entry names no session (a tab bound by hand). Undefined when none has one.
 */
export function ownerPromptAtOf(entries, caller, tab) {
    const own = entries.filter((entry) => entry.team === tab.team && entry.session === tab.session);
    const tabs = tab.callerIsMet && caller !== undefined ? [...own, caller] : own;
    const stamps = tabs.flatMap((entry) => (entry.ownerPromptAt === undefined ? [] : [entry.ownerPromptAt]));
    return stamps.length === 0 ? undefined : Math.max(...stamps);
}
/**
 * The minutes since the owner's last prompt in the meeting's tab when `meeting end` must refuse: the caller's turn
 * was started by a prompt teamrig submitted and that prompt is under `ownerLeftMinutes` old. Undefined when it may
 * end the meeting.
 */
export function ownerStillInMinutes(caller, ownerPromptAt, now, ownerLeftMinutes) {
    if (caller?.lastPromptByKit !== true || ownerPromptAt === undefined) {
        return undefined;
    }
    const quiet = now - ownerPromptAt;
    return quiet < ownerLeftMinutes * MS_PER_MINUTE ? Math.max(0, Math.floor(quiet / MS_PER_MINUTE)) : undefined;
}
/**
 * The minutes since the owner prompted in the meeting's tab when the turn of `tabSession` (the caller's tab, as the
 * host names its session) may not end the meeting; undefined when it may, or when the call runs in no tab.
 */
export async function ownerStillIn(files, kitHome, tabSession, tab, now, ownerLeftMinutes) {
    if (ownerLeftMinutes === 0 || tabSession === undefined || !isHostSessionId(tabSession)) {
        return undefined;
    }
    const registry = new RestoreRegistry(files, restoreSessionsDir(kitHome));
    const caller = await registry.read(tabSession);
    if (caller?.lastPromptByKit !== true) {
        return undefined;
    }
    return ownerStillInMinutes(caller, ownerPromptAtOf(await registry.list(), caller, tab), now, ownerLeftMinutes);
}
export function ownerInRefusal(facts) {
    return (`${facts.what} is still on: the owner prompted in ${facts.where} ${facts.minutes} min ago and this turn was started by ${KIT_NAME}; ` +
        `the owner ends it, or it ends itself ${facts.endsAt}; ${facts.anyway} ends it anyway`);
}
