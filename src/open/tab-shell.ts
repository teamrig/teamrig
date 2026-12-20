import type { TabShell } from '../config/types.ts';
import { posixQuote, powershellQuote } from './quote.ts';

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
