/** Reads a script file a shell line starts, for a guard that reads what the script does. */
export interface ScriptTexts {
  /** The file's text; undefined when it is missing, no file, unreadable or over the guard's size cap. */
  text(path: string): string | undefined;
}

/** For a line run somewhere else (a container, a remote host), whose script files are not on this host. */
export const NO_SCRIPTS: ScriptTexts = { text: () => undefined };
