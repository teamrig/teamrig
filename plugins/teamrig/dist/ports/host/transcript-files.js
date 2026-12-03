/**
 * The transcript files port: where a host keeps its session transcripts and how they are named, so the core finds a
 * session's files without knowing the host's layout (one folder per project, a date tree, ...). The reading of a
 * file's lines is the transcript reader port's; this one only finds files. It lists through the run's
 * {@link TranscriptFolders}, so a test runs it on a world of fixture files.
 */
export {};
