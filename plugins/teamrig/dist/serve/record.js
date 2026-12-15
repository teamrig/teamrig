import { writeAtomic } from "../core/files.js";
import { isNonNegativeInteger, isRecord } from "../core/guards.js";
import { isProof } from "./credentials.js";
/** User-only: read and write for the owner, nothing for anyone else. */
const PRIVATE_MODE = 0o600;
/** The record at `path` on the real filesystem, written through a sibling created with {@link PRIVATE_MODE}. */
export function nodeServeRecordStore(path, files, sleep) {
    return {
        read: () => files.read(path),
        writePrivate: (text) => writeAtomic(path, text, sleep, PRIVATE_MODE),
        remove: () => files.remove(path),
    };
}
/** The record as one JSON line. */
export function serveRecordText(record) {
    return `${JSON.stringify({ port: record.port, pid: record.pid, token: record.token, version: record.version })}\n`;
}
/** The record the text holds; undefined for text that is not one (a torn or hand-edited file), so a start begins anew. */
export function parseServeRecord(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    if (!isRecord(value)) {
        return undefined;
    }
    const { port, pid, token, version } = value;
    if (!isNonNegativeInteger(port) || port < 1 || port > 65_535 || !isNonNegativeInteger(pid) || pid < 1) {
        return undefined;
    }
    if (typeof token !== 'string' || token === '' || typeof version !== 'string') {
        return undefined;
    }
    return { port, pid, token, version };
}
/**
 * The recorded service a second start may reuse, or undefined to start a new one with a new token (T7185, C4). The pid
 * must be alive and the port must answer a fresh nonce with its HMAC under the recorded token. A dead service's port
 * may have been taken by another local user, and a recycled pid proves nothing, so only the proof says the token's
 * holder is listening; a start that trusted less would open the browser at a stranger with a fresh open code.
 */
export async function reusableService(store, checks) {
    const text = await store.read();
    const record = text === undefined ? undefined : parseServeRecord(text);
    if (record === undefined || !checks.alive(record.pid)) {
        return undefined;
    }
    const nonce = checks.mint();
    const answer = await checks.askProof(record.port, nonce);
    return answer !== undefined && isProof(record.token, nonce, answer) ? record : undefined;
}
