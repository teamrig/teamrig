import type { RunningProgram } from '../../../plugin-api/index.ts';

/** OpenCode's native program: `opencode` on Linux and macOS, `opencode.exe` on Windows. */
const OPENCODE_PROGRAM = /^opencode(\.exe)?$/i;
const NODE_PROGRAM = /^node(\.exe)?$/i;
/** The npm wrapper script as Node.js is handed it, if a build runs the CLI through Node. */
const OPENCODE_SCRIPT = /(?:^|[\\/])@opencode[\\/]cli[\\/]bin[\\/]opencode(?:\.js|\.mjs)?$/i;
/** Subcommands that run the shared server or the service manager, never one session. */
const SERVER_SUBCOMMANDS: ReadonlySet<string> = new Set(['serve', 'service']);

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

/** The first argument after `skip` words that is not a flag: the CLI subcommand, lowercased. */
function subcommandOf(words: readonly string[], skip: number): string | undefined {
  for (let index = skip; index < words.length; index += 1) {
    const word = words[index] ?? '';
    if (!word.startsWith('-')) {
      return word.toLowerCase();
    }
  }
  return undefined;
}

/**
 * Whether a process is OpenCode running a session: its own binary or Node running its npm entry, except the shared
 * server (`serve`, including `serve --service`) and the service manager (`service`). Those serve every session and
 * the person's other projects, so counting them as one session's process would keep a closed session alive and make
 * a session end look like ending OpenCode. `opencode-pty.exe` is the shell helper, not a session either.
 */
export function isOpenCodeSessionProcess(process: RunningProgram): boolean {
  const words = wordsOf(process.commandLine);
  if (OPENCODE_PROGRAM.test(process.name)) {
    const subcommand = subcommandOf(words, words.length === 0 ? 0 : 1);
    return subcommand === undefined || !SERVER_SUBCOMMANDS.has(subcommand);
  }
  if (!NODE_PROGRAM.test(process.name)) {
    return false;
  }
  const script = words[1];
  if (script === undefined || !OPENCODE_SCRIPT.test(script)) {
    return false;
  }
  const subcommand = subcommandOf(words, 2);
  return subcommand === undefined || !SERVER_SUBCOMMANDS.has(subcommand);
}
