import { win32 } from 'node:path';
import { writePlaceOf } from "../core/write-places.js";
import { LEDGER_FILE } from "./ledger.js";
import { LINE_SAMPLES_FILE, LINE_SAMPLES_ROLLED_FILE } from "./line-samples.js";
import { deliveryDirOf, DETACHED_DIR, hostLockOf } from "./places.js";
import { PIPELINE_FREEZES_FILE, PIPELINE_FREEZES_LOCK_FILE } from "./pipeline-freezes.js";
/**
 * The delivery queue's places in the state write guard, from the team's delivery config (the defaults when it
 * has none). The queue runs what its own files say (a parked step is a command line, the detached run records, the
 * host lock and its line, the ledger it learns memory needs from): anything in the detached folder (the parked steps
 * with it), the ledger, the host lock and the files beside it named after it, and the pipeline freezes; and the
 * dispatcher's line samples, which the queue never runs but whose reads judge it, so a hand edit would skew the
 * evidence. The queue checks a parked step's words again before it runs (queue-step-guards.ts). The hand-written
 * ledger.md stays open.
 */
export function deliveryWritePlacesOf(delivery, paths) {
    const dir = deliveryDirOf(delivery, paths);
    const hostLock = hostLockOf(delivery.queue, paths);
    const lockDir = win32.dirname(hostLock);
    return {
        guard: 'delivery guard',
        what: 'a file of the delivery queue',
        why: "Only the teamrig CLI writes the queue's files (its parked and detached runs, " +
            'the host lock and its line, the ledger, the line samples, the pipeline freezes): the queue runs and learns from what they say. Use ' +
            'the commands that keep them (`teamrig queue`, `teamrig withdraw`, `teamrig pipeline`), and read a file with a ' +
            'read tool. Do not retry this or route around it: a file that looks wrong goes to the lead.',
        folders: [writePlaceOf(win32.join(dir, DETACHED_DIR))],
        files: [
            win32.join(dir, LEDGER_FILE),
            win32.join(dir, LINE_SAMPLES_FILE),
            win32.join(dir, LINE_SAMPLES_ROLLED_FILE),
            win32.join(lockDir, PIPELINE_FREEZES_FILE),
            win32.join(lockDir, PIPELINE_FREEZES_LOCK_FILE),
        ].map(writePlaceOf),
        stems: [writePlaceOf(hostLock)],
    };
}
