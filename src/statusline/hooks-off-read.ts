import type { TranscriptSource } from '../budget/discover.ts';
import type { Files } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import type { TranscriptReader } from '../ports/host/index.ts';
import { hooksOff, type HooksOffReads } from '../restore/hooks-off.ts';
import { RestoreRegistry, restoreSessionsDir } from '../restore/registry.ts';
import { replyAtEnd } from '../restore/transcript-end.ts';

/**
 * The status line's read of whether its session runs with teamrig's hooks off (T7631), shared by `teamrig statusline`
 * and its lean entry (entry.ts) so both lead the line with the same mark.
 */

/** Where the read looks: the kit home's restore entries, and the host's transcripts with its reader of their lines. */
export interface HooksOffSources {
  readonly files: Files;
  readonly kitHome: string;
  readonly transcripts: Pick<TranscriptSource, 'size' | 'read' | 'changedAt'>;
  /** The host's transcript reader; undefined on a host that keeps none teamrig reads, where no reply is ever found. */
  readonly reader: TranscriptReader | undefined;
}

/** The judgement's reads over `sources`. */
export function hooksOffReads(sources: HooksOffSources): HooksOffReads {
  const registry = new RestoreRegistry(sources.files, restoreSessionsDir(sources.kitHome));
  const { reader, transcripts } = sources;
  return {
    entry: (hostSession) => registry.read(hostSession),
    changedAt: (path) => transcripts.changedAt(path),
    replyAtEnd: (path) => (reader === undefined ? Promise.resolve(undefined) : replyAtEnd(transcripts, reader, path)),
  };
}

/**
 * Whether the session `hostSession` runs with its hooks off at `now`; a read that fails is told through `warn` and
 * answers false, never breaking the status bar (a session id no file may be named by throws in the registry).
 */
export async function hooksOffShown(reads: HooksOffReads, warn: (line: string) => void, hostSession: string, transcriptPath: string | undefined, now: number): Promise<boolean> {
  try {
    return await hooksOff(reads, hostSession, transcriptPath, now);
  } catch (error) {
    warn(`teamrig statusline: whether the session's hooks run was not read: ${errorMessage(error)}`);
    return false;
  }
}
