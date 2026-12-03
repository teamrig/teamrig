/**
 * The transcript files port: where a host keeps its session transcripts and how they are named, so the core finds a
 * session's files without knowing the host's layout (one folder per project, a date tree, ...). The reading of a
 * file's lines is the transcript reader port's; this one only finds files. It lists through the run's
 * {@link TranscriptFolders}, so a test runs it on a world of fixture files.
 */

/** One entry of a folder: its name, whether it is a folder, and when it last changed (epoch ms). */
export interface FolderEntry {
  readonly name: string;
  readonly folder: boolean;
  readonly changedAt: number;
}

/** Listing the folders a host keeps transcripts in. */
export interface TranscriptFolders {
  /** The entries of a folder; empty when it does not exist. */
  entries(dir: string): Promise<readonly FolderEntry[]>;
  /** When a file last changed (epoch ms); undefined when it does not exist or is a folder. */
  changedAt(path: string): Promise<number | undefined>;
}

/** Transcripts by kind: sessions' own, and their helpers' (subagents'). */
export interface TranscriptSet {
  /** The sessions' own transcripts, one per place each ran in. */
  readonly main: readonly string[];
  readonly subagents: readonly string[];
}

/** The transcripts of one host session: its own (none when only its helpers wrote), then its helpers'. */
export interface HostSessionFiles extends TranscriptSet {
  readonly hostSession: string;
}

/** The transcripts of the person of one run, found through its folders. */
export interface SessionTranscripts {
  /**
   * Every session with a transcript written since `since` (epoch ms), with its helpers' files that were, sorted by
   * session id so a run reads them in the same order every time.
   */
  sessionsSince(since: number): Promise<HostSessionFiles[]>;
  /**
   * A session's own transcript: the one it keeps for `project` when it has one there, else its newest anywhere;
   * undefined when it has none.
   */
  fileOf(hostSession: string, project: string | undefined): Promise<string | undefined>;
  /** Where a session started in `project` keeps its own transcript, whether or not it wrote one yet. */
  fileIn(project: string, hostSession: string): string;
  /** The newest session transcript kept for `project`, a helper's left out: the one a session running there writes. */
  newestIn(project: string): Promise<string | undefined>;
  /**
   * When any of these sessions last wrote its own transcript (epoch ms); undefined when none has one. It never lists
   * every transcript, so a hook can afford it.
   */
  lastWriteOf(hostSessions: readonly string[]): Promise<number | undefined>;
  /**
   * The folder the host resumes the session of `transcript` in: `project` or a folder its lines ran in (`tail`, the
   * transcript's last lines), whichever the host files that transcript under; undefined when none, so such a session
   * could not be resumed once closed.
   */
  resumeFolderOf(transcript: string, tail: string, project: string): string | undefined;
}

export interface TranscriptFiles {
  /**
   * The transcripts of the person whose home folder is `userHome`, listed through `folders`; undefined where teamrig
   * has not verified where the host keeps them for that person.
   */
  of(folders: TranscriptFolders, userHome: string): SessionTranscripts | undefined;
}
