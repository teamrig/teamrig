import { homedir } from 'node:os';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { isServedHook } from "../serve/hook-client.js";
import { nodeAskServe } from "../serve/hook-client-node.js";
import { exitHook, isHookRun } from "./hook-exit.js";
import { ignoreClosedPipe, processOutput } from "./closed-pipe.js";
import { nodeEntryParts } from "./entry-host.js";
import { routeEntry } from "./entry-route.js";
const stdoutClosed = ignoreClosedPipe(process.stdout);
ignoreClosedPipe(process.stderr);
const argv = process.argv.slice(2);
/**
 * The CLI's entry script: the `teamrig` launchers and every hook but the guards (`guard-main.ts`) run it. A hook the
 * running `teamrig serve` takes is asked of it first (T7567); the CLI itself loads only when it runs here. Its parts
 * are built in `entry-host.ts`, so this file holds only wiring.
 */
const code = await routeEntry(argv, nodeEntryParts({
    process,
    text,
    homedir,
    isServed: isServedHook,
    askServe: nodeAskServe,
    loadCli: () => import("./node-main.js"),
    out: processOutput(stdoutClosed),
    script: fileURLToPath(import.meta.url),
}));
if (isHookRun(argv)) {
    await exitHook(code, [process.stdout, process.stderr], process.exit);
}
process.exitCode = code;
