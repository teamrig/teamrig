import { availableParallelism } from 'node:os';
import { browserOpenerOf } from "../core/browser-opener.js";
import { mintRandom } from "./credentials.js";
import { HOOK_CAP_MS, HOOK_THREADS_MOST, hookPool } from "./hook-pool.js";
import { hookWorkerUrl, nodeHookThread } from "./hook-thread.js";
import { nodeAskOneTimeCode, nodeAskProof, nodeLocalListener } from "./node-listener.js";
import { nodeServeRecordStore } from "./record.js";
/** A timer on node's clock; unref'd, so a call still waiting never holds the process open at its end. */
const nodeHookTimer = (ms, onTime) => {
    const timer = setTimeout(onTime, ms);
    timer.unref();
    return () => clearTimeout(timer);
};
/** `teamrig serve`'s ports on node: the 127.0.0.1 listener, the user-only record, the proof and code asks, the system's browser opener, the hook threads. */
export function nodeServePorts(deps) {
    return {
        listener: nodeLocalListener,
        recordAt: (path) => nodeServeRecordStore(path, deps.files, deps.sleep),
        askProof: nodeAskProof,
        askOneTimeCode: nodeAskOneTimeCode,
        openBrowser: browserOpenerOf(deps.programs, deps.platform),
        mint: mintRandom,
        hookPool: (script) => hookPool({
            size: Math.min(HOOK_THREADS_MOST, availableParallelism()),
            script,
            capMs: HOOK_CAP_MS,
            timer: nodeHookTimer,
            startThread: () => nodeHookThread(hookWorkerUrl(script)),
        }),
    };
}
