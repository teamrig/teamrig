import { homedir } from 'node:os';
import { extname } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { ignoreClosedPipe, processOutput } from '../cli/closed-pipe.ts';
import { HOST_PROGRAM_TIMEOUT_MS, loadRunningHost } from '../composition/host-ports.ts';
import { nodeFiles } from '../core/files.ts';
import { errorMessage } from '../core/guards.ts';
import { resolveKitHome } from '../core/home.ts';
import { realSleep, systemClock } from '../core/lock.ts';
import { nodeProgramRunner } from '../core/program-runner.ts';
import { isUnsupported } from '../ports/host/unsupported.ts';
import type { EntryDeps } from './entry.ts';
import { runStatusLineEntry } from './entry-run.ts';
import { HEAD_FILE_CHECKOUT } from './head-file.ts';

/**
 * The status line's entry script (T6808): `entry-main.js [--pass]`, which the status line launcher runs for each
 * refresh. It loads only the lean entry and the running host, and imports the CLI (`node-main.ts`) only when the lean
 * entry cannot answer, running `teamrig statusline` in this process instead of starting another. It always exits 0:
 * the launcher reads a nonzero exit as a launcher that has no such entry and runs the full command again.
 */

const stdoutClosed = ignoreClosedPipe(process.stdout);
ignoreClosedPipe(process.stderr);

/** `.ts` in a checkout, `.js` in the build: the scripts this one names carry the same. */
const extension = extname(fileURLToPath(import.meta.url));

async function entryDeps(): Promise<EntryDeps> {
  const running = await loadRunningHost(nodeProgramRunner(HOST_PROGRAM_TIMEOUT_MS));
  const { statusLine, usage } = running.ports({ env: process.env, platform: process.platform });
  return {
    files: nodeFiles(realSleep),
    now: systemClock.now,
    kitHome: resolveKitHome(process.env, homedir()),
    cwd: process.cwd(),
    checkout: HEAD_FILE_CHECKOUT,
    host: { name: running.name, statusLine, usage: isUnsupported(usage) ? undefined : usage },
  };
}

async function runFull(argv: readonly string[], input: string): Promise<void> {
  // Imported here, not at the top: a refresh the lean entry answers never loads the CLI.
  const { runWithNode } = await import('../cli/node-main.ts');
  await runWithNode(argv, {
    out: processOutput(stdoutClosed),
    script: fileURLToPath(new URL(`../cli/main${extension}`, import.meta.url)),
    readStdin: () => Promise.resolve(input),
  });
}

try {
  await runStatusLineEntry(process.argv.slice(2), {
    readStdin: () => text(process.stdin),
    deps: entryDeps,
    write: (line) => process.stdout.write(line),
    writeError: (line) => process.stderr.write(line),
    runFull,
  });
} catch (error) {
  process.stderr.write(`teamrig statusline: ${errorMessage(error)}\n`);
}
process.exitCode = 0;
