import type { TeamPaths } from '../core/home.ts';
import type { TimeZone } from '../core/zone.ts';
import type { HookEvent } from '../ports/host/index.ts';
import { RefreshStore } from '../refresh/store.ts';
import { cutOffStartLine } from '../restore/cut-off-words.ts';
import { readCutOffNote } from './cut-off-read.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * What a start says of session `id`'s cut-off turn, undefined when it has nothing to say. The note's own conversation
 * keeps the note, as its next good turn end removes it. A fresh start takes it over from the conversation before and
 * removes it, so it is given once: no turn end of the new conversation would. A fork, or another conversation resumed,
 * is not told: the cut-off turn is neither its own nor the one it follows.
 */
export async function cutOffStartLineOf(runtime: CliRuntime, paths: Pick<TeamPaths, 'refresh' | 'handover'>, id: string, { start, session }: Pick<HookEvent, 'start' | 'session'>, zone: TimeZone): Promise<string | undefined> {
  if (start === undefined || start === 'forked') {
    return undefined;
  }
  const note = await readCutOffNote(runtime, paths, id);
  if (note === undefined) {
    return undefined;
  }
  if (note.hostSession === session) {
    return cutOffStartLine(note, true, zone);
  }
  if (start !== 'cleared' && start !== 'new') {
    return undefined;
  }
  // A note that stays is only said again at the next fresh start: no reason to keep this one from saying it.
  await runtime.files.remove(new RefreshStore(runtime.files, paths).cutOffNotePath(id)).catch(() => undefined);
  return cutOffStartLine(note, false, zone);
}
