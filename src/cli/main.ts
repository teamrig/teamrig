import { homedir } from 'node:os';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { isServedHook } from '../serve/hook-client.ts';
import { nodeAskServe } from '../serve/hook-client-node.ts';
import { exitHook, isHookRun } from './hook-exit.ts';
import { ignoreClosedPipe, processOutput } from './closed-pipe.ts';
import { routeEntry } from './entry-route.ts';

const stdoutClosed = ignoreClosedPipe(process.stdout);
ignoreClosedPipe(process.stderr);

const argv = process.argv.slice(2);
/**
 * The CLI's entry script: the `teamrig` launchers and every hook but the guards (`guard-main.ts`) run it. A hook the
 * running `teamrig serve` takes is asked of it first (T7567); the CLI itself loads only when it runs here.
 */
const code = await routeEntry(argv, {
  isServed: isServedHook,
  readStdin: () => text(process.stdin),
  // Own process on purpose: this hook process is the caller the service runs the hook for, so its values are sent.
  ask: (line, stdin) => nodeAskServe(line, stdin, { env: process.env, cwd: process.cwd(), callerPid: process.pid, parentPid: process.ppid, userHome: homedir() }),
  runCli: async (line, readStdin) => {
    const { runWithNode } = await import('./node-main.ts');
    return runWithNode(line, { out: processOutput(stdoutClosed), script: fileURLToPath(import.meta.url), readStdin });
  },
  write: (answer) => process.stdout.write(answer),
  writeError: (answer) => process.stderr.write(answer),
});
if (isHookRun(argv)) {
  await exitHook(code, [process.stdout, process.stderr], process.exit);
}
process.exitCode = code;
