import type { TabShell } from '../config/types.ts';
import { posixQuote, powershellQuote } from './quote.ts';
import type { ProcessInfo } from './session-processes.ts';

/** A shell `keepShellArgv` starts, by its process name, with or without Windows' ending. */
const KEEP_SHELL_NAME = /^(powershell|pwsh|bash|zsh|sh)(\.exe)?$/i;
/** PowerShell's keep-open switch, as `keepShellArgv` writes it. */
const NO_EXIT = /(^|\s)-NoExit(\s|$)/i;
/** The POSIX line's tail that swaps the shell for an interactive one, as `keepShellArgv` writes it. */
const EXEC_INTERACTIVE = /; exec (bash|zsh|sh) -i$/;
/** The session's launch, quoted as both quoters write it: what tells a session tab's keep-shell from a person's own shell. */
const QUOTED_LAUNCH = "'launch'";

/**
 * Whether `info` is a shell `keepShellArgv` started to keep a session tab open: a shell of that name whose command
 * line has the keep-open shape and runs a session's launch. teamrig ends it when it ends the session itself (close,
 * idle close, a restart into a new tab), so only a person's own exit of the AI CLI leaves the prompt.
 */
export function isKeepShell(info: ProcessInfo): boolean {
  if (!KEEP_SHELL_NAME.test(info.name) || !info.commandLine.includes(QUOTED_LAUNCH)) {
    return false;
  }
  return NO_EXIT.test(info.commandLine) || EXEC_INTERACTIVE.test(info.commandLine.trimEnd());
}

/**
 * The argument list a tab runs so `shell` stays open at its prompt once the command in `argv` ends (`open.tabShell`):
 * PowerShell runs it under `-NoExit`; a POSIX shell runs it, then replaces itself with an interactive one. Every
 * argument is quoted, so none is read as syntax. PowerShell's script names the program in plain text, as a tab
 * reopened by hand does, so the end of a tab (`tabProcessOf`) still tells its shell from its command line.
 * An empty `argv` runs nothing, so it is handed back as is.
 */
export function keepShellArgv(shell: TabShell, argv: readonly string[]): readonly string[] {
  if (argv.length === 0) {
    return argv;
  }
  switch (shell) {
    case 'powershell':
    case 'pwsh':
      return [shell, '-NoExit', '-Command', `& ${argv.map(powershellQuote).join(' ')}`];
    case 'bash':
    case 'zsh':
    case 'sh':
      return [shell, '-c', `${argv.map(posixQuote).join(' ')}; exec ${shell} -i`];
  }
}
