import { homedir } from 'node:os';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ignoreClosedPipe, processOutput } from "../cli/closed-pipe.js";
import { HOST_PROGRAM_TIMEOUT_MS, loadRunningHost } from "../composition/host-ports.js";
import { nodeTranscriptSource } from "../budget/discover.js";
import { nodeFiles } from "../core/files.js";
import { resolveKitHome } from "../core/home.js";
import { realSleep, systemClock } from "../core/lock.js";
import { nodeProgramRunner } from "../core/program-runner.js";
import { portIfSupported } from "../ports/host/unsupported.js";
import { runStatusLineEntry, streamEntryIo } from "./entry-run.js";
import { HEAD_FILE_CHECKOUT } from "./head-file.js";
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
// Own process on purpose: the status line's entry script, run as its own process for one session.
async function entryDeps() {
    const running = await loadRunningHost(nodeProgramRunner(HOST_PROGRAM_TIMEOUT_MS));
    const { statusLine, usage, transcripts } = running.ports({ env: process.env, platform: process.platform });
    return {
        files: nodeFiles(realSleep),
        now: systemClock.now,
        kitHome: resolveKitHome(process.env, homedir()),
        cwd: process.cwd(),
        checkout: HEAD_FILE_CHECKOUT,
        transcripts: nodeTranscriptSource,
        host: { name: running.name, statusLine, usage: portIfSupported(usage), transcripts: portIfSupported(transcripts) },
    };
}
async function runFull(argv, input) {
    // Imported here, not at the top: a refresh the lean entry answers never loads the CLI.
    const { runWithNode } = await import("../cli/node-main.js");
    await runWithNode(argv, {
        out: processOutput(stdoutClosed),
        script: fileURLToPath(new URL(`../cli/main${extension}`, import.meta.url)),
        readStdin: () => Promise.resolve(input),
    });
}
await runStatusLineEntry(process.argv.slice(2), { ...streamEntryIo(process.stdin, process.stdout, process.stderr), deps: entryDeps, runFull });
process.exitCode = 0;
