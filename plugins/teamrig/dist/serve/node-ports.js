import { browserOpenerOf } from "../core/browser-opener.js";
import { mintRandom } from "./credentials.js";
import { nodeAskOneTimeCode, nodeAskProof, nodeLocalListener } from "./node-listener.js";
import { nodeServeRecordStore } from "./record.js";
/** `teamrig serve`'s ports on node: the 127.0.0.1 listener, the user-only record, the proof and code asks, the system's browser opener. */
export function nodeServePorts(deps) {
    return {
        listener: nodeLocalListener,
        recordAt: (path) => nodeServeRecordStore(path, deps.files, deps.sleep),
        askProof: nodeAskProof,
        askOneTimeCode: nodeAskOneTimeCode,
        openBrowser: browserOpenerOf(deps.programs, deps.platform),
        mint: mintRandom,
    };
}
