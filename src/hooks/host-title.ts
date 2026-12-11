import type { HintLog } from './hint-log.ts';

/**
 * A title the host gave a session itself, not one a person set: a host may title the session a fork starts (Claude
 * Code's /branch writes one before the fork's SessionStart), and teamrig would otherwise read it as a rename and never
 * give the tab its session's name back. Kept in the hint log, once per host session and title, so it ages out with
 * the other hints; a later title that differs is the person's again.
 */
const HOST_TITLE_REASON = 'host-title:';

function reasonOf(title: string): string {
  return `${HOST_TITLE_REASON}${title}`;
}

/** Records `title` as the one the host gave `hostSession`. */
export async function recordHostTitle(log: HintLog, hostSession: string, title: string, at: Date): Promise<void> {
  await log.record(hostSession, reasonOf(title), at);
}

/** Whether `title` is the one the host gave `hostSession` (recordHostTitle). */
export async function isHostTitle(log: HintLog, hostSession: string, title: string): Promise<boolean> {
  return log.shown(hostSession, reasonOf(title));
}
