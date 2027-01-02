import { homedir } from 'node:os';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { isServedHook } from '../serve/hook-client.ts';
import { nodeAskServe } from '../serve/hook-client-node.ts';
import { endsOnceAnswered, exitOnceFlushed } from './hook-exit.ts';
import { ignoreClosedPipe, processOutput } from './closed-pipe.ts';
import { nodeEntryParts } from './entry-host.ts';
import { routeEntry } from './entry-route.ts';
import { lookUpProgramsOnPathOnly } from './program-lookup.ts';

// Own process on purpose: the command's entry script sets the lookup of its own process, before it starts any program.
lookUpProgramsOnPathOnly(process.env, process.platform);
const stdoutClosed = ignoreClosedPipe(process.stdout);
ignoreClosedPipe(process.stderr);

const argv = process.argv.slice(2);
/**
 * The CLI's entry script: the `teamrig` launchers and every hook but the guards (`guard-main.ts`) run it. A hook the
 * running `teamrig serve` takes is asked of it first (T7567); the CLI itself loads only when it runs here. Its parts
 * are built in `entry-host.ts`, so this file holds only wiring.
 */
const code = await routeEntry(
  argv,
  nodeEntryParts({
    process,
    text,
    homedir,
    isServed: isServedHook,
    askServe: nodeAskServe,
    loadCli: () => import('./node-main.ts'),
    out: processOutput(stdoutClosed),
    script: fileURLToPath(import.meta.url),
  }),
);
if (endsOnceAnswered(argv)) {
  await exitOnceFlushed(code, [process.stdout, process.stderr], process.exit);
}
process.exitCode = code;
