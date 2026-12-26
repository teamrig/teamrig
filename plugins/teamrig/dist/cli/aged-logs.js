import { ACT_LOG_AGE } from "../acts/act-log.js";
import { DEFAULT_LOCK } from "../config/defaults.js";
import { AgedLogFile, HOOK_LOG_AGE, STATE_LOG_AGE } from "../core/aged-log.js";
import { stringField } from "../core/guards.js";
import { markHostSessionOf } from "../inbox/marks.js";
import { fileLockOf } from "./file-locks.js";
/**
 * The hooks' aged logs: what they showed each Claude Code session, so each inbox line or hint is shown once
 * (inbox-shown, bind-hints), how the prompt refusal answered each prompt (prompt-answers), and each mod hand's tick
 * that threw or stalled (hand-trace, #1818).
 */
const HOOK_LOGS = ['inbox-shown', 'bind-hints', 'prompt-answers', 'hand-trace'];
/**
 * The team's logs whose writes move their old records to the state archive: the hooks', the act log, and the wake and
 * idle-pass logs (T4689).
 */
export const AGED_LOGS = [...HOOK_LOGS, 'acts', 'wakes', 'idle-pass'];
/**
 * The key inbox/shown.ts takes a shown mark's newest by: its inbox and host session. A mark naming no session
 * is no key's, so it stays until it ages out; `lastShownOf` (newest on an inbox, any session) still finds its own.
 */
const shownMarkKey = (record) => {
    const area = stringField(record, 'area');
    const hostSession = markHostSessionOf(record);
    return area === undefined || typeof hostSession !== 'string' ? undefined : JSON.stringify([area, hostSession]);
};
export function agedLogSpec(paths, log) {
    switch (log) {
        case 'inbox-shown':
            return { live: paths.inboxShown, lock: paths.inboxShownLock, policy: HOOK_LOG_AGE, keyOf: shownMarkKey };
        case 'bind-hints':
            return { live: paths.bindHints, lock: paths.bindHintsLock, policy: HOOK_LOG_AGE };
        case 'prompt-answers':
            return { live: paths.promptAnswers, lock: paths.promptAnswersLock, policy: HOOK_LOG_AGE };
        case 'hand-trace':
            return { live: paths.handTraceLog, lock: paths.handTraceLock, policy: HOOK_LOG_AGE };
        case 'acts':
            return { live: paths.acts, lock: paths.actsLock, policy: ACT_LOG_AGE };
        case 'wakes':
            return { live: paths.wakeLog, lock: paths.wakeLogLock, policy: STATE_LOG_AGE };
        case 'idle-pass':
            return { live: paths.idlePassLog, lock: paths.idlePassLogLock, policy: STATE_LOG_AGE };
    }
}
/**
 * An aged log, locked on every write and archived by age (core/aged-log.ts, T336); inbox-shown also archives each
 * mark a newer one for its inbox and session supersedes, one per prompt that showed lines, once the newer one is a day
 * old. Its lock keeps the default timings, not the team's `lock`: the session-start hook writes bind-hints and a run
 * logs its act when no config loads, and every writer of one lock must agree on when a held lock is stale.
 */
export function agedLogOf(runtime, paths, log) {
    const { files, clock } = runtime;
    const { live, lock, policy, keyOf } = agedLogSpec(paths, log);
    return new AgedLogFile({ files, clock, mutex: fileLockOf(runtime, lock, DEFAULT_LOCK) }, { live, archive: paths.archive, name: log }, policy, keyOf);
}
