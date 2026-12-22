import { parentPort } from 'node:worker_threads';
import { callerEnv } from "./caller-env.js";
import { isHookThreadRun } from "./hook-thread-messages.js";
/** What a thrown value says, to carry across the thread as text. */
function messageOf(cause) {
    return cause instanceof Error ? cause.message : String(cause);
}
/**
 * One run on this thread: the CLI with the call's arguments, stdin, folder, caller's process and environment, never
 * the server's. Its lines are kept and sent whole, as the client prints them at once, each ending with a newline as
 * the process's stdio wrote it.
 */
async function answer(main, run, platform) {
    let stdout = '';
    let stderr = '';
    const entry = {
        out: {
            stdout: (line) => {
                stdout += `${line}\n`;
            },
            stderr: (line) => {
                stderr += `${line}\n`;
            },
        },
        script: run.script,
        readStdin: () => Promise.resolve(run.stdin),
    };
    const context = { env: callerEnv(run.env, platform), cwd: run.cwd, callerPid: run.callerPid, parentPid: run.parentPid };
    try {
        const exitCode = await main(run.argv, entry, context);
        return { kind: 'answered', stdout, stderr, exitCode };
    }
    catch (cause) {
        return { kind: 'crashed', message: messageOf(cause) };
    }
}
/**
 * Serves hook runs on `port` (T7567): loads the CLI with `load`, says loaded or load-failed, then answers each run the
 * server sends, one at a time, as the pool sends a thread one run at a time. The CLI's modules stay loaded between
 * runs, which is what a resident teamrig saves; every value a run reads of its caller comes from the run. Exported so
 * a spec drives it on a MessageChannel, where the coverage run sees it.
 */
export async function serveHookRuns(port, load, platform) {
    const post = (message) => port.postMessage(message);
    let main;
    try {
        main = await load();
    }
    catch (cause) {
        post({ kind: 'load-failed', message: messageOf(cause) });
        return;
    }
    port.on('message', (value) => {
        if (isHookThreadRun(value)) {
            void answer(main, value, platform).then(post);
        }
        else {
            post({ kind: 'crashed', message: 'the hook thread got a run it cannot read' });
        }
    });
    post({ kind: 'loaded' });
}
// Outside a worker there is no server to answer; the pool takes a thread that ends without loading as a failed one.
if (parentPort !== null) {
    void serveHookRuns(parentPort, async () => (await import("../cli/node-main.js")).runWithNode, process.platform);
}
