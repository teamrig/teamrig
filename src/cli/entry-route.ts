import type { HookAsk } from '../serve/hook-client.ts';
import type { ProcessExit } from './runtime.ts';

/**
 * How the CLI's entry (`main.ts`) routes one run (T7567): a hook line the running `teamrig serve` takes is asked of it
 * first, and runs in this process only when the service cannot answer; every other run loads the CLI as before. The
 * CLI (`node-main.ts` and the graph it wires) loads only on that path, so an answered hook never pays its load.
 */

/** What the route reaches; `main.ts` wires the process, the hook client and the CLI's own load. */
export interface EntryParts {
  /** Whether the service takes this line (hook-client.ts `isServedHook`). */
  readonly isServed: (argv: readonly string[]) => boolean;
  /** The process's whole stdin. */
  readonly readStdin: () => Promise<string>;
  /** Asks the service to run the line; a fallback, or a throw, runs it here. */
  readonly ask: (argv: readonly string[], stdin: string) => Promise<HookAsk>;
  /** Loads the CLI and runs `argv` with `readStdin` as its input. */
  readonly runCli: (argv: readonly string[], readStdin: () => Promise<string>) => Promise<ProcessExit>;
  /** Writes text to the process's stdout or stderr as it is. */
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
}

/** Runs `argv` through the service when it answers, else through the CLI here; resolves with the run's exit code. */
export async function routeEntry(argv: readonly string[], parts: EntryParts): Promise<ProcessExit> {
  if (!parts.isServed(argv)) {
    return parts.runCli(argv, parts.readStdin);
  }
  // stdin is read once: the ask and a run here after its fallback share the one read.
  let stdinRead: Promise<string> | undefined;
  const readStdin = (): Promise<string> => (stdinRead ??= parts.readStdin());
  const asked = await askOrFallback(argv, readStdin, parts.ask);
  if (asked.kind === 'fallback') {
    return parts.runCli(argv, readStdin);
  }
  if (asked.stdout !== '') {
    parts.write(asked.stdout);
  }
  if (asked.stderr !== '') {
    parts.writeError(asked.stderr);
  }
  return asked.exitCode;
}

/** The ask's result, with a throw (stdin unreadable, the client failing) taken as a fallback the CLI then meets anew. */
async function askOrFallback(argv: readonly string[], readStdin: () => Promise<string>, ask: EntryParts['ask']): Promise<HookAsk> {
  try {
    return await ask(argv, await readStdin());
  } catch {
    return { kind: 'fallback', reason: 'unreachable' };
  }
}
