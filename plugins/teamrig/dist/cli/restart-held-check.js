import { plainLine } from "../core/printable.js";
import { SecretScanner } from "../core/secrets.js";
import { helperCapOf } from "../refresh/helper-hold.js";
import { RefreshStore } from "../refresh/store.js";
/** The held flag's line: `RESTART-HELD ...`. */
export function formatHeldFlag(flag) {
    return `RESTART-HELD ${flag.text}`;
}
/** A held flag's key, for `check --new`: one hold is one flag, however long it goes on. */
export function heldFlagKey({ session, since }) {
    return `held ${session} ${since}`;
}
/**
 * RESTART-HELD (#2896), for `check`: each session whose refresh its live helpers hold for longer than
 * `refresh.helperHoldMaxMinutes`, whatever `refresh.helperHoldAction` does about it, by the record its restart keeps
 * (src/refresh/helper-hold.ts). Only a hold that still stands counts: the record is of the pending request, its
 * restart still runs, and so does the session's own process. None while the minutes are 0.
 */
export async function restartHeldFlags(files, sessionRuns, paths, config, zone, now) {
    const { maxMs, action } = helperCapOf(config.refresh);
    if (maxMs === 0) {
        return [];
    }
    const store = new RefreshStore(files, paths);
    const secrets = new SecretScanner(config.register.secretPatterns);
    const flags = await Promise.all(config.sessions.map(async (session) => {
        const [hold, request] = [await store.hold(session), await store.restart(session)];
        const helpers = hold?.helpers ?? null;
        if (helpers === null || request === undefined || now - helpers.since < maxMs) {
            return [];
        }
        if (!(await store.heldRestartAlive(session, request.at, now)) || !(await sessionRuns(request.pid))) {
            return [];
        }
        const next = action === 'clear' ? 'its next ask runs /clear, which ends them' : 'stop them in its tab, or type /clear there, which ends them';
        const text = `${paths.team}/${session}'s refresh is held since ${zone.clock(new Date(helpers.since))}, past refresh.helperHoldMaxMinutes (${config.refresh.helperHoldMaxMinutes} min): ${secrets.redact(plainLine(helpers.why))}; ${next}`;
        return [{ session, since: helpers.since, text }];
    }));
    return flags.flat();
}
