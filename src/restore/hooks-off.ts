import { HOOKLESS_MS } from './hookless.ts';
import type { RestoreEntry } from './entry.ts';

/**
 * Whether one session runs with teamrig's hooks off, for its own status line (T7631): the Stop hooks' team check
 * (hookless.ts) names such a tab to the lead, but a person outside a team, or a tab whose hooks never started (an
 * install that failed part-way, a plugin the host never loaded), has no one to tell; the tab itself must say so.
 * The same heartbeat decides: the session's restore entry, written by its hooks at each prompt and turn end, against
 * the last reply in its transcript.
 */

/** What the judgement reads; each read is made only when the one before leaves the answer open. */
export interface HooksOffReads {
  /** The session's restore entry; undefined when its hooks never wrote one. */
  entry(hostSession: string): Promise<RestoreEntry | undefined>;
  /** When the file last changed, in epoch ms; undefined with no file. */
  changedAt(path: string): Promise<number | undefined>;
  /** The main thread's last reply at the transcript's end (transcript-end.ts); undefined with none. */
  replyAtEnd(path: string): Promise<number | undefined>;
}

/**
 * True when the session's last reply came over `HOOKLESS_MS` after its hooks last wrote, or when it replied with no
 * hook ever writing its entry (a hook writes it at the prompt, before any reply). A fresh entry answers at once, so a
 * working tab with its hooks on reads one small file a refresh; the transcript is stat'ed only past a stale entry and
 * read only when it moved past it. `transcriptPath` is the status input's, else the entry's; with neither, nothing
 * can be judged and the answer is false, as it is for every read that finds nothing.
 */
export async function hooksOff(reads: HooksOffReads, hostSession: string, transcriptPath: string | undefined, now: number): Promise<boolean> {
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
