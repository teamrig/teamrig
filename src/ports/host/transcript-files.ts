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

/**
 * The folders a host keeps transcripts in, and a file's bytes: a host that files a session by when it started, not
 * by where, writes the folder it ran in inside the transcript, so finding a project's sessions reads their first line.
 */
export interface TranscriptPlaces extends TranscriptFolders {
  /** Up to `length` bytes of a file from `offset`; fewer at its end. It throws when the file cannot be read. */
  read(path: string, offset: number, length: number): Promise<Uint8Array>;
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
  /**
   * Where the session ran, as a local report may print it: the project folder, a worktree's folded into its
   * repository's, the person's home folder shown as `~`. One place per session, though it may have run in more.
   * Left out by a host that files sessions by date, not by folder.
   */
  readonly place?: string;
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
  /**
   * The transcript the host resumes a session from when that session is resumed in `project`; undefined when there is
   * none it would find there, so the session could not be resumed in `project`.
   */
  resumeFileOf(project: string, hostSession: string): Promise<string | undefined>;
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

/**
 * How the core reads the handles `of()` names when they are not files on disk: the transcript places' byte reader
 * (`read` and `changedAt`) plus `size`, scoped to the adapter's handles. Nothing past the port learns that a handle is
 * not a file path.
 */
export interface TranscriptContent extends Pick<TranscriptPlaces, 'read' | 'changedAt'> {
  /** The handle's size in bytes, or undefined when it is gone. */
  size(handle: string): Promise<number | undefined>;
}

export interface TranscriptFiles {
  /**
   * The transcripts of the person whose home folder is `userHome`, found through `places`; undefined where teamrig
   * has not verified where the host keeps them for that person.
   */
  of(places: TranscriptPlaces, userHome: string): SessionTranscripts | undefined;
  /**
   * A host whose sessions are not files of their own returns its reader for the handles `of()` names, so the core
   * reads them the same way it reads a file path. Hosts with files leave it out, and the run's file reader reads
   * their handles.
   */
  content?(places: TranscriptPlaces, userHome: string): TranscriptContent | undefined;
}
