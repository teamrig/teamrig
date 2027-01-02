import type { Files } from '../core/files.ts';
import { hiddenStartsDir, readHiddenStarts } from '../open/hidden-starts.ts';
import type { UnownedWarning } from './unowned.ts';

/** Past any start still under way: two silent launchers take 30 s, and most hooks are ended at 60 s. */
export const HIDDEN_START_LOST_MS = 5 * 60_000;

/**
 * START-LOST (T7981), for `check`: each hidden start (a restart, a wake, a close, an update) whose caller was gone
 * before the start ended, by the record it left (src/open/hidden-starts.ts). It may have run all the same, as the
 * caller may have been ended just after its launcher finished. The records are this machine's, every team's, so each
 * is a warning no session owns and goes to the lead, once a record.
 */
export async function hiddenStartWarnings(files: Pick<Files, 'read' | 'list'>, kitHome: string, now: number): Promise<UnownedWarning[]> {
  const lost = (await readHiddenStarts(files, kitHome)).filter(({ at }) => now - at > HIDDEN_START_LOST_MS);
  return lost.map(({ name, what, at }) => ({
    key: `start-lost ${name}`,
    source: `the hidden start records in ${hiddenStartsDir(kitHome)}`,
    text:
      `START-LOST ${what}, to start with no window at ${new Date(at).toISOString()}, may not have run: what started it was ended first. ` +
      `Check that its work was done, run it again if not, then delete ${name} there`,
  }));
}
