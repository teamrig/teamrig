import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { exitHook, isHookRun } from "./hook-exit.js";
import { ignoreClosedPipe, processOutput } from "./closed-pipe.js";
import { runWithNode } from "./node-main.js";
const stdoutClosed = ignoreClosedPipe(process.stdout);
ignoreClosedPipe(process.stderr);
const argv = process.argv.slice(2);
/** The CLI's entry script: the `teamrig` launchers and every hook but the guards (`guard-main.ts`) run it. */
const code = await runWithNode(argv, {
    out: processOutput(stdoutClosed),
    script: fileURLToPath(import.meta.url),
    readStdin: () => text(process.stdin),
});
if (isHookRun(argv)) {
    await exitHook(code, [process.stdout, process.stderr], process.exit);
}
process.exitCode = code;
