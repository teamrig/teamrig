import type { RunningProgram } from '../../../plugin-api/index.ts';

/** OpenCode's native program: `opencode` on Linux and macOS, `opencode.exe` on Windows. */
const OPENCODE_PROGRAM = /^opencode(\.exe)?$/i;
const NODE_PROGRAM = /^node(\.exe)?$/i;
/** The npm wrapper script as Node.js is handed it, if a build runs the CLI through Node. */
const OPENCODE_SCRIPT = /(?:^|[\\/])@opencode[\\/]cli[\\/]bin[\\/]opencode(?:\.js|\.mjs)?$/i;

/**
 * OpenCode 2.5.1 top-level subcommands from `opencode --help` that never run one person's interactive session:
 * the shared server and ACP server, one-shot management and utility commands, and session management. `run` and
 * `mini` are withheld because they start a session; a bare word that is none of these is a project folder.
 */
const NON_SESSION_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'upgrade',
  'update',
  'uninstall',
  'acp',
  'api',
  'debug',
  'auth',
  'mcp',
  'plugin',
  'models',
  'stats',
  'session',
  'service',
  'reload',
  'machine',
  'pair',
  'serve',
]);

/**
 * OpenCode 2.5.1 flags that take a value, from `opencode --help`, `opencode serve --help`, `opencode run --help`
 * and `opencode mini --help`. Their value is skipped so a flag before the subcommand does not make that value read
 * as the subcommand. 2.5.1's top-level help has no `--port` or `--hostname`; both are in `serve --help`, beside
 * `--cors`, and stay listed in case a later top-level help adds them.
 */
const VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--server',
  '--port',
  '--hostname',
  '--cors',
  '--session',
  '-s',
  '--prompt',
  '-p',
  '--completions',
  '--log-level',
  '--model',
  '-m',
  '--agent',
  '--format',
  '--file',
  '-f',
  '--title',
  '--worktree',
  '-w',
  '--replay-limit',
]);

/** Bare words that name a server or server manager, wherever they sit among the bare words. */
const SERVER_WORDS: ReadonlySet<string> = new Set(['serve', 'service', 'acp']);

/**
 * The prompt flag (`--prompt`, `-p`, or `--prompt=<text>`). The launcher passes the prompt last, and a process list
 * on Linux and macOS joins its words without quotes, so its text can hold a bare `serve`, `service` or `acp`.
 */
const PROMPT_FLAG = /^(?:--prompt|-p)(?:=|$)/;

/** A command line's words, keeping a double-quoted word whole and without its quotes. */
export function wordsOf(commandLine: string): readonly string[] {
  const words: string[] = [];
  const word = /[\s\0]*(?:"([^"]*)"|([^\s\0]+))/y;
  for (;;) {
    const match = word.exec(commandLine);
    if (match === null) {
      break;
    }
    words.push(match[1] ?? match[2] ?? '');
  }
  return words;
}

/** The bare words after `skip` words: non-flag words, with the values of value-taking flags left out, up to a prompt. */
function bareWordsOf(words: readonly string[], skip: number): readonly string[] {
  const bare: string[] = [];
  for (let index = skip; index < words.length; index += 1) {
    const word = words[index] ?? '';
    if (word === '--') {
      for (let rest = index + 1; rest < words.length; rest += 1) {
        bare.push((words[rest] ?? '').toLowerCase());
      }
      break;
    }
    if (PROMPT_FLAG.test(word)) {
      break;
    }
    if (!word.startsWith('-')) {
      bare.push(word.toLowerCase());
      continue;
    }
    if (VALUE_FLAGS.has(word)) {
      index += 1;
    }
  }
  return bare;
}

/**
 * Whether a process is OpenCode running a session: its own binary or Node running its npm entry, except the shared
 * server (`serve`, including `serve --service`), the ACP server, the service manager and the one-shot subcommands
 * from 2.5.1's `opencode --help`. Those serve every session, the person's other projects or a single management
 * command, so counting them as one session's process would keep a closed session alive and make a session end look
 * like ending OpenCode. `opencode-pty.exe` is the shell helper, not a session either.
 *
 * A `serve`, `service` or `acp` anywhere among the bare words reads as a server, never a session, so a value-taking
 * flag missing from `VALUE_FLAGS` cannot hide one behind its value. The bare words stop at a prompt flag, since the
 * launcher passes the prompt last and a process list shows its words unquoted. A project folder named `serve` is
 * started as the working directory (a bare `opencode` line) or named by a path word such as `/work/serve`, both still
 * sessions.
 *
 * An empty command line is not a session: it names no subcommand or folder, and a hidden `opencode serve` or an
 * unreadable process must never keep a session alive. A bare `opencode` (with flags, a `--session`, a `--prompt` or
 * a project folder) has no non-session subcommand, so it reads as a session.
 */
export function isOpenCodeSessionProcess(process: RunningProgram): boolean {
  const words = wordsOf(process.commandLine);
  if (OPENCODE_PROGRAM.test(process.name)) {
    return words.length > 0 && isSessionLine(words, 1);
  }
  if (!NODE_PROGRAM.test(process.name)) {
    return false;
  }
  const script = words[1];
  if (script === undefined || !OPENCODE_SCRIPT.test(script)) {
    return false;
  }
  return isSessionLine(words, 2);
}

/** Whether the bare words from `skip` on name a session rather than a server or one-shot subcommand. */
function isSessionLine(words: readonly string[], skip: number): boolean {
  const bare = bareWordsOf(words, skip);
  if (bare.some((word) => SERVER_WORDS.has(word))) {
    return false;
  }
  return !NON_SESSION_SUBCOMMANDS.has(bare[0] ?? '');
}
