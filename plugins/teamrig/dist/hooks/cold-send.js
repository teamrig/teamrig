import { stringField } from "../core/guards.js";
import { hostSessionOf } from "../core/host-session.js";
import { parseJsonl, toJsonlLine } from "../core/jsonl.js";
/**
 * The cold-send hook, PreToolUse on SendMessage. A message wakes its receiver, and a receiver idle
 * past Claude Code's prompt cache wakes cold: its first call re-reads its whole context at full
 * price, about eight times a warm wake. So a message to a team session idle `coldAfterMinutes` or
 * longer is held once, with a note to write an inbox line instead (with wakes on, marked `--wake now`
 * when the receiver must act now, so lines posted together wake it once), or to send it again: the
 * same tab's next send to it within RESEND_WINDOW_MS goes through. With wakes on that resend is kept
 * for a live back-and-forth; with them off it carries every ask for that session.
 */
export const COLD_SEND_VERSION = 1;
/** How long after a hold the same tab's send to the same session goes through. */
export const RESEND_WINDOW_MS = 15 * 60 * 1000;
/** How much of the hold log is read: far more than one resend window's holds, never the whole log. */
export const COLD_SEND_TAIL_BYTES = 64 * 1024;
/** The message this event's call sends; undefined for a call of any other kind or one naming no receiver. */
export function sentMessageOf(event) {
    const { call } = event;
    return call?.kind !== 'message' || call.to === undefined ? undefined : { to: call.to, text: call.text ?? '' };
}
/** Whether a session idle `idleMs` wakes cold; `coldAfterMinutes` 0 never does. */
export function isCold(idleMs, coldAfterMinutes) {
    return coldAfterMinutes > 0 && idleMs >= coldAfterMinutes * 60_000;
}
/**
 * `cold-sends.jsonl`: one `{"v":1,"claudeSession":"…","to":"…","at":"…"}` line per hold. A later teamrig's line
 * names the tab `hostSession`, and its hold counts here too: both share the log until every tab has reloaded.
 */
export class JsonlColdSendLog {
    files;
    path;
    constructor(files, path) {
        this.files = files;
        this.path = path;
    }
    /** Read from the log's tail, so its size never slows a send; a damaged line is skipped. */
    async heldSince(hostSession, to, since) {
        const { records } = parseJsonl((await this.files.readTail(this.path, COLD_SEND_TAIL_BYTES)) ?? '');
        return records.some((line) => {
            const at = Date.parse(stringField(line.record, 'at') ?? '');
            return hostSessionOf(line.record, 'claudeSession') === hostSession && stringField(line.record, 'to') === to && at >= since.getTime();
        });
    }
    async record(hostSession, to, at) {
        await this.files.append(this.path, toJsonlLine({ v: COLD_SEND_VERSION, claudeSession: hostSession, to, at: at.toISOString() }));
    }
}
const SEND = { kind: 'send' };
export function coldSendReason(facts) {
    const minutes = Math.floor(facts.idleMs / 60_000);
    const window = RESEND_WINDOW_MS / 60_000;
    const held = `Held once: ${facts.name} has been idle ${minutes} min, so this message would wake it cold (its first call re-reads its whole context at full price, about 8 times a warm wake). `;
    const line = `${facts.command} inbox add --to ${facts.to} --text "..."`;
    if (!facts.wakeNow) {
        return (held +
            `If it need not act now (no blocker, incident, decision or same-area conflict), write one inbox line instead: ${line}. ` +
            `If it must go now, put every ask you have for ${facts.name} in this one message and send it again: a send to it within ${window} min goes through.`);
    }
    return (held +
        `Write it as one inbox line instead: ${line}, with --wake now if it must act now (a blocker, incident, decision or same-area conflict), so lines posted together wake it once. ` +
        `Only for a live back-and-forth, send it again: a send to it within ${window} min goes through.`);
}
/**
 * Send or hold. A cold receiver's first send from a tab is held and recorded; the tab's next send
 * to it within the window goes. A log that cannot be read or written never holds a message: the
 * hold saves tokens, and a send held for good would cost a blocker. A hold counts once per send, so
 * it is recorded only where `mayActOnce` allows it (`CliRuntime.mayActOnce`), asked only when one is due.
 */
export async function decideColdSend(log, facts, mayActOnce) {
    if (!isCold(facts.idleMs, facts.coldAfterMinutes)) {
        return SEND;
    }
    try {
        if (await log.heldSince(facts.hostSession, facts.to, new Date(facts.now.getTime() - RESEND_WINDOW_MS))) {
            return SEND;
        }
        if (!mayActOnce()) {
            return SEND;
        }
        await log.record(facts.hostSession, facts.to, facts.now);
    }
    catch {
        return SEND;
    }
    return { kind: 'hold', reason: coldSendReason(facts) };
}
