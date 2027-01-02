/** How long a hook call may take on the server before it is stopped and the client runs the hook itself. */
export const HOOK_CAP_MS = 10_000;
/** The most hook threads a resident teamrig keeps: hooks are short, and each thread holds a loaded CLI. */
export const HOOK_THREADS_MOST = 4;
/**
 * Hook threads for a resident teamrig (T7567): at most `size` run at once, the rest wait first in, first out. A call
 * past its cap is answered timed-out, and the thread running it is stopped, since a run cannot be cut off any other
 * way, and its place goes to a fresh thread. A thread that fails or ends answers its call failed and is replaced the
 * same way. A thread that hands a run back is as good as before and serves the next call. A call failed, timed out or
 * handed back is never a verdict: the client runs the hook in its own process.
 */
export function hookPool(parts) {
    const idle = [];
    const loading = new Set();
    const running = new Set();
    const waiting = [];
    let started = 0;
    let closed = false;
    const spend = (thread) => {
        thread.terminate();
        started -= 1;
    };
    // A load outlives the call that started it: a call past its cap while the thread loads goes to the client, and the
    // thread, once loaded, serves the next. Stopping it there would restart every load on a slow host, and none finish.
    const load = () => {
        started += 1;
        const thread = parts.startThread();
        loading.add(thread);
        thread.loaded.then(() => {
            if (loading.delete(thread)) {
                idle.push(thread);
                drain();
            }
        }, () => {
            if (loading.delete(thread)) {
                spend(thread);
                // A load that fails will fail again for the calls still waiting: each goes to the client now.
                for (const job of waiting.splice(0)) {
                    job.settle({ kind: 'failed' });
                }
            }
        });
    };
    const drain = () => {
        while (!closed && waiting.length > 0) {
            const thread = idle.pop();
            if (thread === undefined) {
                if (started < parts.size && loading.size < waiting.length) {
                    load();
                    continue;
                }
                return;
            }
            const job = waiting.shift();
            if (job === undefined) {
                idle.push(thread);
                return;
            }
            start(job, thread);
        }
    };
    const start = (job, thread) => {
        job.thread = thread;
        running.add(job);
        thread.run({ ...job.call, argv: [...job.call.argv], script: parts.script }).then((answer) => {
            if (!running.delete(job)) {
                return;
            }
            idle.push(thread);
            job.settle(answer);
            drain();
        }, () => {
            if (!running.delete(job)) {
                return;
            }
            spend(thread);
            job.settle({ kind: 'failed' });
            drain();
        });
    };
    const run = (call) => new Promise((resolve) => {
        if (closed) {
            resolve({ kind: 'failed' });
            return;
        }
        let settled = false;
        const job = {
            call,
            settle: (outcome) => {
                if (!settled) {
                    settled = true;
                    job.cancelTimer();
                    resolve(outcome);
                }
            },
            cancelTimer: parts.timer(parts.capMs, () => {
                const queued = waiting.indexOf(job);
                if (queued >= 0) {
                    waiting.splice(queued, 1);
                }
                if (running.delete(job) && job.thread !== undefined) {
                    spend(job.thread);
                }
                job.settle({ kind: 'timed-out' });
                drain();
            }),
        };
        waiting.push(job);
        drain();
    });
    return {
        run,
        close: () => {
            closed = true;
            for (const thread of [...idle.splice(0), ...loading]) {
                thread.terminate();
            }
            loading.clear();
            for (const job of [...running]) {
                running.delete(job);
                job.thread?.terminate();
                job.settle({ kind: 'failed' });
            }
            for (const job of waiting.splice(0)) {
                job.settle({ kind: 'failed' });
            }
            started = 0;
        },
    };
}
