import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { isHookThreadMessage } from "./hook-thread-messages.js";
/** hook-worker beside this module, with this module's own extension (.ts from source, .js from the built plugin). */
export function hookWorkerUrl() {
    return new URL(`./hook-worker${extname(fileURLToPath(import.meta.url))}`, import.meta.url);
}
/**
 * A hook thread on node (T7567): hook-worker.ts in a worker thread. A run waits for the thread's loaded message; the
 * first failure (load-failed, a message it cannot read, a crash, an error, an exit) spends the thread, rejecting the
 * run in hand and every later one, so the pool replaces it. As with the guard thread, an error only notes its cause
 * and the exit fails with it, since Node delivers every message the thread posted before its exit.
 */
export function nodeHookThread(workerScript) {
    const worker = new Worker(workerScript);
    let failure;
    let pending;
    // The listeners sit in the executor so they settle the load directly; a reject after the load settled does nothing.
    const loaded = new Promise((markLoaded, markLoadFailed) => {
        const fail = (cause) => {
            failure ??= { cause };
            markLoadFailed(failure.cause);
            pending?.reject(failure.cause);
            pending = undefined;
        };
        worker.on('message', (value) => {
            if (!isHookThreadMessage(value)) {
                fail(new Error('the hook thread sent a message the server cannot read'));
                return;
            }
            switch (value.kind) {
                case 'loaded':
                    markLoaded();
                    return;
                case 'load-failed':
                case 'crashed':
                    fail(new Error(value.message));
                    return;
                case 'answered': {
                    const answered = pending;
                    pending = undefined;
                    answered?.resolve({ stdout: value.stdout, stderr: value.stderr, exitCode: value.exitCode });
                    return;
                }
            }
        });
        let thrown;
        worker.on('error', (cause) => {
            thrown = { cause };
        });
        worker.on('exit', (code) => fail(thrown === undefined ? new Error(`the hook thread ended with exit ${code}`) : thrown.cause));
    });
    // A thread that fails before any run asks for it must not leave an unhandled rejection.
    loaded.catch(() => undefined);
    return {
        loaded,
        run: async (run) => {
            await loaded;
            return new Promise((resolve, reject) => {
                if (failure !== undefined) {
                    reject(failure.cause);
                    return;
                }
                pending = { resolve, reject };
                worker.postMessage(run);
            });
        },
        terminate: () => {
            void worker.terminate();
        },
    };
}
