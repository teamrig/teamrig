import { posix, win32 } from 'node:path';
import { LEDGER_FILE } from "../delivery/ledger.js";
import { LINE_SAMPLES_FILE, LINE_SAMPLES_ROLLED_FILE } from "../delivery/line-samples.js";
import { deliveryDirOf, DETACHED_DIR, hostLockOf } from "../delivery/places.js";
import { PIPELINE_FREEZES_FILE, PIPELINE_FREEZES_LOCK_FILE } from "../delivery/pipeline-freezes.js";
import { refusal } from "./permission.js";
/** A path as the guard compares it: one slash, `.` and `..` resolved, any case (Windows paths are case-blind). */
function placeOf(path) {
    return posix.normalize(path.replaceAll('\\', '/')).replace(/\/+$/, '').toLowerCase();
}
/** The team's delivery places the guard refuses, from its delivery config (the defaults when it has none). */
export function deliveryWritePlacesOf(delivery, paths) {
    const dir = deliveryDirOf(delivery, paths);
    const hostLock = hostLockOf(delivery.queue, paths);
    const lockDir = win32.dirname(hostLock);
    return {
        folders: [placeOf(win32.join(dir, DETACHED_DIR))],
        files: [
            win32.join(dir, LEDGER_FILE),
            win32.join(dir, LINE_SAMPLES_FILE),
            win32.join(dir, LINE_SAMPLES_ROLLED_FILE),
            win32.join(lockDir, PIPELINE_FREEZES_FILE),
            win32.join(lockDir, PIPELINE_FREEZES_LOCK_FILE),
        ].map(placeOf),
        stems: [placeOf(hostLock)],
    };
}
/** Whether `path` is one of `places`. */
export function isDeliveryPlace(path, places) {
    const place = placeOf(path);
    return (places.folders.some((folder) => place.startsWith(`${folder}/`)) ||
        places.files.includes(place) ||
        places.stems.some((stem) => place === stem || place.startsWith(`${stem}.`)));
}
/** The event's file-tool call, the only kind the guard reads; undefined for any other call. */
function editCallOf(event) {
    const { call } = event;
    return call?.kind === 'edit' ? call : undefined;
}
/** Whether the call is a file tool's write of a named file: any other call needs no team config. */
export function writesAFile(event) {
    return editCallOf(event)?.files.some(({ path }) => path !== undefined) ?? false;
}
/** A written path as the guard reads it: a relative one from the call's folder. */
function absoluteOf(path, cwd) {
    return win32.isAbsolute(path) || posix.isAbsolute(path) || cwd === undefined ? path : `${cwd}/${path}`;
}
/** The first delivery file the call writes; undefined when it writes none. */
function deliveryWriteOf(event, places) {
    const call = editCallOf(event);
    const written = call?.files.find(({ path }) => path !== undefined && isDeliveryPlace(absoluteOf(path, event.cwd), places));
    return call === undefined || written?.path === undefined
        ? undefined
        : { path: written.path, reach: `this ${call.name} writes ${written.path}, a file of the delivery queue` };
}
/** What in the call writes a delivery file, for the reason; undefined when nothing does. */
export function deliveryWriteReach(event, places) {
    return deliveryWriteOf(event, places)?.reach;
}
/** Why the call is refused, with what to do instead. */
export function deliveryWriteReason(reach) {
    return (`teamrig delivery guard: ${reach}. Only the teamrig CLI writes the queue's files (its parked and detached runs, ` +
        "the host lock and its line, the ledger, the line samples, the pipeline freezes): the queue runs and learns from what they say. Use " +
        'the commands that keep them (`teamrig queue`, `teamrig withdraw`, `teamrig pipeline`), and read a file with a ' +
        'read tool. Do not retry this or route around it: a file that looks wrong goes to the lead.');
}
/** The guard's reply to a call: a refusal naming the file when it writes a delivery file, else none. */
export function deliveryWriteGuardReply(event, places) {
    const write = deliveryWriteOf(event, places);
    return write === undefined ? undefined : refusal(deliveryWriteReason(write.reach), [write.path]);
}
