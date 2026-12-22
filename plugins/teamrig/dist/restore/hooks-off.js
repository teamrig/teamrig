import { HOOKLESS_MS } from "./hookless.js";
/**
 * True when the session's last reply came over `HOOKLESS_MS` after its hooks last wrote, or when it replied with no
 * hook ever writing its entry (a hook writes it at the prompt, before any reply). A fresh entry answers at once, so a
 * working tab with its hooks on reads one small file a refresh; the transcript is stat'ed only past a stale entry and
 * read only when it moved past it. `transcriptPath` is the status input's, else the entry's; with neither, nothing
 * can be judged and the answer is false, as it is for every read that finds nothing.
 */
export async function hooksOff(reads, hostSession, transcriptPath, now) {
    const entry = await reads.entry(hostSession);
    const hookAt = entry?.updatedAt;
    if (hookAt !== undefined && now - hookAt <= HOOKLESS_MS) {
        return false;
    }
    const path = transcriptPath ?? entry?.transcriptPath;
    if (path === undefined) {
        return false;
    }
    const changed = await reads.changedAt(path);
    if (changed === undefined || (hookAt !== undefined && changed - hookAt <= HOOKLESS_MS)) {
        return false;
    }
    const replyAt = await reads.replyAtEnd(path);
    return replyAt !== undefined && (hookAt === undefined || replyAt - hookAt > HOOKLESS_MS);
}
