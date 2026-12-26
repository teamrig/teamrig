import type { TeamPaths } from '../core/home.ts';
import { RefreshStore } from '../refresh/store.ts';
import { parseCutOffNote, type CutOffNote } from '../restore/cut-off-note.ts';
import { builtInToolsOf } from './host.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * Session `id`'s cut-off note, whichever conversation it speaks of; undefined when there is none, or when it cannot be
 * read or fails its strict reader. Its readers say "outcome unknown" then, so a note's fault never stops a prompt.
 */
export async function readCutOffNote(runtime: CliRuntime, paths: Pick<TeamPaths, 'refresh' | 'handover'>, id: string): Promise<CutOffNote | undefined> {
  const text = await runtime.files.read(new RefreshStore(runtime.files, paths).cutOffNotePath(id)).catch(() => undefined);
  return text === undefined ? undefined : parseCutOffNote(text, builtInToolsOf(runtime));
}

/** The note only when it speaks of conversation `hostSession`: another conversation's says nothing of this one's turn. */
export async function cutOffNoteOf(runtime: CliRuntime, paths: Pick<TeamPaths, 'refresh' | 'handover'>, id: string, hostSession: string): Promise<CutOffNote | undefined> {
  const note = await readCutOffNote(runtime, paths, id);
  return note?.hostSession === hostSession ? note : undefined;
}
