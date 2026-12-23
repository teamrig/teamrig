import type { HookProcessContext } from '../serve/hook-client-node.ts';
import type { HookAsk } from '../serve/hook-client.ts';
import type { EntryParts } from './entry-route.ts';
import type { NodeEntry } from './node-main.ts';
import type { Output, ProcessExit } from './runtime.ts';

/** The parts of Node.js's `process` the CLI entry's parts reach. */
export interface EntryProcess {
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
  readonly env: NodeJS.ProcessEnv;
  cwd(): string;
  readonly pid: number;
  readonly ppid: number;
}

/** The CLI as its dynamic import gives it (node-main.ts). */
export interface EntryCli {
  readonly runWithNode: (argv: readonly string[], entry: NodeEntry) => Promise<ProcessExit>;
}

/** What the CLI entry's parts are built from: Node.js's process and stream reader as they are, the client and the CLI. */
export interface EntryHostDeps {
  readonly process: EntryProcess;
  readonly text: (stream: NodeJS.ReadableStream) => Promise<string>;
  readonly homedir: () => string;
  /** Whether the service takes this line (hook-client.ts `isServedHook`). */
  readonly isServed: EntryParts['isServed'];
  /** The service's hook client (hook-client-node.ts `nodeAskServe`). */
  readonly askServe: (argv: readonly string[], stdin: string, context: HookProcessContext) => Promise<HookAsk>;
  /** Loads the CLI: a dynamic import, so a hook the service answered never pays its load (T7567). */
  readonly loadCli: () => Promise<EntryCli>;
  /** Where the CLI's lines go: the process's stdio, quiet once stdout's reader closed (closed-pipe.ts). */
  readonly out: Output;
  /** The entry script itself, which `teamrig open`, the idle pass and the restart start again. */
  readonly script: string;
}

/**
 * The parts the CLI entry (`main.ts`) routes a run through, built here and not in the entry so their specs run
 * in-process: the entry's own specs run it as a child, where a served hook's ask is never reached and its closures went
 * uncounted by the coverage gate, as the guard entry's did (T6851). The entry holds only wiring.
 */
export function nodeEntryParts(deps: EntryHostDeps): EntryParts {
  const own = deps.process;
  return {
    isServed: deps.isServed,
    readStdin: () => deps.text(own.stdin),
    // The hook's own process is the caller the service runs the hook for, so its values are sent.
    ask: (argv, stdin) => deps.askServe(argv, stdin, { env: own.env, cwd: own.cwd(), callerPid: own.pid, parentPid: own.ppid, userHome: deps.homedir() }),
    runCli: async (argv, readStdin) => {
      const cli = await deps.loadCli();
      return cli.runWithNode(argv, { out: deps.out, script: deps.script, readStdin });
    },
    write: (answer) => {
      own.stdout.write(answer);
    },
    writeError: (answer) => {
      own.stderr.write(answer);
    },
  };
}
