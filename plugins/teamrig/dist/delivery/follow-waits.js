import { join } from 'node:path';
import { isRecord, isStringArray } from "../core/guards.js";
const RECORD_NAME = /^[A-Za-z0-9-]+\.json$/;
function isTime(value) {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}
function isWaitingOn(value) {
    return value === undefined || (isRecord(value) && typeof value['text'] === 'string' && isTime(value['since']));
}
function isFollowWaiter(value) {
    return (isRecord(value) &&
        typeof value['id'] === 'string' &&
        typeof value['pid'] === 'number' &&
        typeof value['session'] === 'string' &&
        typeof value['purpose'] === 'string' &&
        isTime(value['arrivedAt']) &&
        isStringArray(value['follows']) &&
        (value['run'] === undefined || typeof value['run'] === 'string') &&
        isWaitingOn(value['waitingOn']));
}
function parseWaiter(text) {
    if (text === undefined) {
        return undefined;
    }
    try {
        const value = JSON.parse(text);
        return isFollowWaiter(value) ? value : undefined;
    }
    catch {
        return undefined;
    }
}
/** The steps waiting on the tasks they follow, one record each beside the host lock's line. */
export class FollowWaits {
    dir;
    ports;
    constructor(lockPath, ports) {
        this.dir = `${lockPath}.after`;
        this.ports = ports;
    }
    pathOf(id) {
        return join(this.dir, `${id}.json`);
    }
    /** Records this process's step as waiting on `follows`. */
    async join(step) {
        const waiter = { id: this.ports.newId(), pid: this.ports.pid, ...step };
        await this.ports.files.makeFolder(this.dir);
        await this.ports.files.write(this.pathOf(waiter.id), JSON.stringify(waiter));
        return waiter;
    }
    /** Says in its record what the step waits on now; false when the record is gone (withdrawn), which it does not write back. */
    async tell(waiter, text) {
        if (!(await this.holds(waiter.id))) {
            return false;
        }
        const waitingOn = { text, since: new Date(this.ports.clock.now()).toISOString() };
        await this.ports.files.write(this.pathOf(waiter.id), JSON.stringify({ ...waiter, waitingOn }));
        return true;
    }
    /** Whether the step's record is still there: false once it was withdrawn. */
    async holds(id) {
        return (await this.ports.files.read(this.pathOf(id))) !== undefined;
    }
    /** Removes the step's record; false when it was already gone, as a withdrawn step's is. */
    async leave(id) {
        return this.ports.files.remove(this.pathOf(id));
    }
    /** The live waiting steps, first queued first; a record whose process is gone, or unreadable, is left out. */
    async list() {
        const names = (await this.ports.files.list(this.dir)).filter((name) => RECORD_NAME.test(name));
        const waiters = [];
        for (const name of names) {
            const waiter = parseWaiter(await this.ports.files.read(join(this.dir, name)));
            if (waiter !== undefined && this.ports.alive(waiter.pid)) {
                waiters.push(waiter);
            }
        }
        return waiters.sort((a, b) => Date.parse(a.arrivedAt) - Date.parse(b.arrivedAt));
    }
    /** Withdraws the waiting steps of `session` that `chosen` picks: removes each record, so it stops at its next look. Those removed. */
    async withdraw(session, chosen) {
        const done = [];
        for (const waiter of await this.list()) {
            if (waiter.session === session && chosen(waiter) && (await this.leave(waiter.id))) {
                done.push(waiter);
            }
        }
        return done;
    }
}
/**
 * Waits until the tasks the step follows have landed, looking again every `pollMs`, with no time limit: a task may
 * wait on an approval or a review for hours. A step that need not wait records nothing. One that waits keeps its
 * record (`FollowWaits`) while it does, and stops once that record is withdrawn; past `alertAfterMs` it alerts once, so
 * a long wait is never silent.
 */
export async function waitForFollows(waits, ports, request, hooks) {
    let readiness = await hooks.look();
    if (readiness.kind !== 'wait') {
        return readiness.kind === 'go' ? { kind: 'go' } : { kind: 'refused', reason: readiness.reason };
    }
    const { clock, sleep } = ports;
    const start = clock.now();
    const waiter = await waits.join(request);
    let told;
    let alerted = false;
    try {
        for (;;) {
            if (readiness.kind === 'go') {
                return (await waits.leave(waiter.id)) ? { kind: 'go' } : { kind: 'withdrawn' };
            }
            if (readiness.kind === 'refuse') {
                return { kind: 'refused', reason: readiness.reason };
            }
            if (readiness.reason !== told) {
                told = readiness.reason;
                hooks.onWait({ cause: 'after', text: readiness.reason });
                if (!(await waits.tell(waiter, readiness.reason))) {
                    return { kind: 'withdrawn' };
                }
            }
            const waited = clock.now() - start;
            if (!alerted && waited >= request.alertAfterMs) {
                alerted = true;
                await hooks.alert(readiness.reason, waited);
            }
            await sleep(request.pollMs);
            hooks.stop?.throwIfAborted();
            if (!(await waits.holds(waiter.id))) {
                return { kind: 'withdrawn' };
            }
            readiness = await hooks.look();
        }
    }
    finally {
        await waits.leave(waiter.id);
    }
}
