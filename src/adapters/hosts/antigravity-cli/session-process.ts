import type { RunningProgram, SessionIdentity, SessionPlace } from '../../../plugin-api/index.ts';

/**
 * Matches Antigravity CLI's own binary (`agy` or `agy.exe`) and no loose substring, so a reused PID belonging to
 * another program is never treated as an Antigravity session.
 */
const AGY_PROGRAM = /^agy(\.exe)?$/i;

/**
 * Non-session subcommands listed by `agy --help` (daemons such as `remote-control`, `mic-serve`, and `acp`, plus
 * short-lived commands such as `update` and `models`). A process whose first argument after the program is one of
 * these is not an interactive session.
 */
const AGY_SUBCOMMANDS = new Set([
  'acp',
  'agent',
  'agents',
  'changelog',
  'conversations',
  'help',
  'install',
  'mcp',
  'mic-serve',
  'models',
  'plugin',
  'plugins',
  'remote-control',
  'update',
  'usage',
]);

/** The command line's first words, each as the shell hands it: a quoted word without its quotes. */
function leadingWords(commandLine: string, count: number): readonly string[] {
  const words: string[] = [];
  const word = /\s*(?:"([^"]*)"|'([^']*)'|(\S+))/y;
  while (words.length < count) {
    const match = word.exec(commandLine);
    if (match === null) {
      break;
    }
    words.push(match[1] ?? match[2] ?? match[3] ?? '');
  }
  return words;
}

/** Whether `process` is Antigravity CLI's own binary running an interactive session rather than a subcommand or daemon. */
export function isAntigravitySessionProcess(process: RunningProgram): boolean {
  if (!AGY_PROGRAM.test(process.name)) {
    return false;
  }
  const [, firstArg] = leadingWords(process.commandLine, 2);
  return firstArg === undefined || !AGY_SUBCOMMANDS.has(firstArg.toLowerCase());
}

/** Antigravity CLI has no CLI fork subcommand that starts a new process from an earlier conversation id. */
export function isForkOf(_commandLine: string, _session: string): boolean {
  return false;
}

/** Antigravity CLI runs no background job host whose command line names a session id. */
export function backgroundJobSession(_lineage: readonly RunningProgram[]): string | undefined {
  return undefined;
}

/** Antigravity CLI tells no start word or session kind in the environment, so it says nothing of a place. */
export function sessionPlaceOf(_told: Pick<SessionIdentity, 'startedAs' | 'sessionKind'>): SessionPlace | undefined {
  return undefined;
}
