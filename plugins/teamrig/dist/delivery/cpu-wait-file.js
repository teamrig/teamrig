import { isRecord } from "../core/guards.js";
/**
 * How long, once a line's wait on a busy CPU ran out, its steps start without another one. On a host that stays busy a
 * wait per step adds up past what the line can start, and each look is itself slow there.
 */
export const CPU_PASS_MS = 30 * 60_000;
/** When the wait `text` describes began, in ms; undefined when the text is no such record. */
function parseSince(text) {
    try {
        const value = JSON.parse(text);
        const since = isRecord(value) && typeof value['since'] === 'string' ? Date.parse(value['since']) : Number.NaN;
        return Number.isNaN(since) ? undefined : since;
    }
    catch {
        return undefined;
    }
}
/**
 * The host line's one wait on a busy CPU, `<lock>.cpu-wait` (T7734): when it began, shared by every step in line, so
 * the steps behind the one that waited it out do not each wait again. It counts for the wait's bound and
 * `CPU_PASS_MS` after it, or until a look finds the CPU idle enough. A file the host refuses to read, write or remove
 * never fails a step: each step also bounds its own wait.
 */
export class CpuWaitFile {
    path;
    ports;
    constructor(path, ports) {
        this.path = path;
        this.ports = ports;
    }
    /** When the line's wait of at most `boundMs` began; undefined with none, or one whose pass is over or that a changed clock puts ahead of now. */
    async since(boundMs) {
        const text = await this.ports.files.read(this.path).catch(() => undefined);
        const since = text === undefined ? undefined : parseSince(text);
        const age = since === undefined ? -1 : this.ports.clock.now() - since;
        return age >= 0 && age < boundMs + CPU_PASS_MS ? since : undefined;
    }
    /** Starts the line's wait at `since`. */
    async begin(since) {
        await this.ports.files.write(this.path, JSON.stringify({ since: new Date(since).toISOString() })).catch(() => undefined);
    }
    /** Ends the line's wait: the CPU was idle enough. */
    async end() {
        await this.ports.files.remove(this.path).catch(() => undefined);
    }
}
