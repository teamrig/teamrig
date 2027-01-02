import { isRecord } from "../core/guards.js";
import { parseObject, VERSION_FIELD } from "../core/jsonl.js";
import { CPU_READ_GAP_MS, idlePctBetween } from "./cpu.js";
/**
 * The shortest span a stored sample is compared over, so one short spike neither holds nor frees every start. A new
 * sample is stored only once the newest is this old: stored at every read, callers a second apart would leave none
 * old enough to compare with.
 */
export const MIN_WINDOW_MS = 10_000;
/** The longest span: an older sample tells of a load that may be long gone. */
export const MAX_WINDOW_MS = 60_000;
/**
 * How long a start stays listed: as long as a window reaches back from its reading, and once more, as that reading may
 * have waited for the admit file before it is used.
 */
const START_KEPT_MS = 2 * MAX_WINDOW_MS;
/** The format of both files; any other reads as no file. */
const FORMAT = 1;
/** A tab, a wake, a light merge or a small step: an estimate, not a measure. */
export const LIGHT_START = { cores: 1, heavy: false };
/** A heavy step that runs `workers` processes at once. */
export function heavyStart(workers) {
    return { cores: workers, heavy: true };
}
/** What a {@link CeilingFull} says, as a wait, a refusal or a warning names it. */
export function ceilingFullText({ busyPct, startingCores, maxPct }) {
    const starting = startingCores === 0 ? '' : `, and ${startingCores} of its cores counted for what just started`;
    return `host CPU ${busyPct}% busy${starting}; nothing new starts over ${maxPct}% (host.cpuMaxPct)`;
}
const UNMEASURED = { kind: 'unmeasured' };
const ROOM = { kind: 'room' };
function isCount(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
function isSample(value) {
    return isRecord(value) && isCount(value['at']) && isCount(value['cores']) && isCount(value['idleMs']) && isCount(value['totalMs']);
}
function isListedStart(value) {
    return isRecord(value) && isCount(value['at']) && isCount(value['cores']) && typeof value['heavy'] === 'boolean';
}
/** The sound entries of a file's list `name`; none for a file of another format or one that is no JSON. */
function entriesOf(text, name, isEntry) {
    const file = text === undefined ? undefined : parseObject(text);
    const entries = file?.[VERSION_FIELD] === FORMAT ? file[name] : undefined;
    return Array.isArray(entries) ? entries.filter(isEntry) : [];
}
/**
 * The host's CPU ceiling (T8427): whether one more start fits under `maxPct` percent of the host's CPU time, whatever
 * is to start. Every process on the host shares two files beside the host lock: `<lock>.cpu-samples`, the counters read
 * lately, and `<lock>.cpu-starts`, the starts let in lately.
 *
 * The counters only grow and are the same for every process, so one read compared with a stored sample gives the true
 * average between the two, with no wait. {@link measure} reads the CPU and is called only by who has something to
 * start; {@link admit} then decides, under the admit file, and reads none. Who only asks, and starts nothing by the
 * answer, takes {@link look}.
 *
 * Neither file is trusted: a sample that cannot be of this host since it started is left out, and a file that cannot be
 * read or written holds nothing back. `maxPct` 100 turns the ceiling off: nothing is read or written.
 */
export class CpuCeiling {
    samplesPath;
    startsPath;
    maxPct;
    ports;
    constructor(lockPath, maxPct, ports) {
        this.samplesPath = `${lockPath}.cpu-samples`;
        this.startsPath = `${lockPath}.cpu-starts`;
        this.maxPct = maxPct;
        this.ports = ports;
    }
    /** The reading for a start that can wait: with no sample to compare with, the CPU is read twice, `CPU_READ_GAP_MS` apart. */
    async measure() {
        if (this.off) {
            return UNMEASURED;
        }
        const first = this.read();
        const base = await this.baseFor(first);
        if (base !== undefined) {
            return readingBetween(base, first);
        }
        await this.ports.sleep(CPU_READ_GAP_MS);
        return readingBetween(first, this.read());
    }
    /**
     * The reading for a hook, which never sleeps: its time limit is shared with the guards, and a hook that runs out of
     * time refuses nothing. `unmeasured` with no sample to compare with; the one it leaves serves the next look.
     */
    async glance() {
        if (this.off) {
            return UNMEASURED;
        }
        const now = this.read();
        const base = await this.baseFor(now);
        return base === undefined ? UNMEASURED : readingBetween(base, now);
    }
    /** {@link admit}'s answer with nothing listed: for who asks ahead of a start, or may not wait for the admit file. */
    async look(reading, start) {
        return this.off ? ROOM : this.answer(reading, start, await this.listed());
    }
    /** Lists a start that goes whatever the room, so those after it count it. The caller holds the admit file. */
    async note(start) {
        if (!this.off) {
            await this.list(start, await this.listed());
        }
    }
    /**
     * Whether `start` may go by `reading`, listing it when so. The caller holds the host's admit file, so no two starts
     * are judged on the same room.
     *
     * With no start let in that the reading does not show, the measure alone decides. Each further start adds the cores of
     * all those it does not show, its own too, so an idle host takes several at once and a nearly full one takes one,
     * until a later reading shows its real load.
     */
    async admit(reading, start) {
        if (this.off) {
            return ROOM;
        }
        const listed = await this.listed();
        const answer = this.answer(reading, start, listed);
        if (answer.kind === 'room') {
            await this.list(start, listed);
        }
        return answer;
    }
    get off() {
        return this.maxPct >= 100;
    }
    maxWorkers() {
        return Math.max(1, Math.floor((this.ports.cpu.cores() * this.maxPct) / 100));
    }
    workerCap() {
        const most = this.maxWorkers();
        return most < this.ports.cpu.cores() ? most : undefined;
    }
    answer(reading, start, listed) {
        if (reading.kind !== 'measured') {
            return ROOM;
        }
        const unseen = listed.filter((one) => one.at >= reading.showsBefore);
        const startingCores = unseen.reduce((sum, one) => sum + one.cores, 0);
        const startingPct = unseen.length === 0 ? 0 : ((startingCores + start.cores) * 100) / this.ports.cpu.cores();
        const secondHeavy = start.heavy && unseen.some((one) => one.heavy);
        return secondHeavy || reading.busyPct + startingPct > this.maxPct ? { kind: 'full', busyPct: reading.busyPct, startingCores, maxPct: this.maxPct } : ROOM;
    }
    /** The starts let in lately. */
    async listed() {
        const now = this.ports.clock.now();
        return entriesOf(await this.load(this.startsPath), 'starts', isListedStart).filter((one) => one.at <= now && now - one.at <= START_KEPT_MS);
    }
    async list({ cores, heavy }, listed) {
        await this.save(this.startsPath, { starts: [...listed, { at: this.ports.clock.now(), cores, heavy }] });
    }
    read() {
        const { cpu, clock } = this.ports;
        const { idleMs, totalMs } = cpu.times();
        return { at: clock.now(), cores: cpu.cores(), idleMs, totalMs };
    }
    /** The youngest stored sample at least `MIN_WINDOW_MS` older than `now`; stores `now` when the newest is that old. */
    async baseFor(now) {
        const stored = entriesOf(await this.load(this.samplesPath), 'samples', isSample)
            .filter((sample) => isComparable(sample, now))
            .toSorted((a, b) => a.at - b.at);
        const newest = stored.at(-1);
        if (newest === undefined || now.at - newest.at >= MIN_WINDOW_MS) {
            await this.save(this.samplesPath, { samples: [...stored, now] });
        }
        return stored.findLast((sample) => now.at - sample.at >= MIN_WINDOW_MS);
    }
    load(path) {
        return this.ports.files.read(path).catch(() => undefined);
    }
    async save(path, lists) {
        await this.ports.files.write(path, JSON.stringify({ [VERSION_FIELD]: FORMAT, ...lists })).catch(() => undefined);
    }
}
/**
 * Whether `sample` can be compared with `now`: of the last `MAX_WINDOW_MS`, with no counter above the live one (a host
 * started again since counts from 0) and over as many cores. So an old, planted or damaged sample misleads one window
 * at most.
 */
function isComparable(sample, now) {
    const ageMs = now.at - sample.at;
    return ageMs >= 0 && ageMs <= MAX_WINDOW_MS && sample.idleMs <= now.idleMs && sample.totalMs <= now.totalMs && sample.cores === now.cores;
}
/** The load between two reads. Two close together show no start of the last `MIN_WINDOW_MS`: its program may still be loading. */
function readingBetween(before, after) {
    const idlePct = idlePctBetween(before, after);
    return idlePct === undefined ? UNMEASURED : { kind: 'measured', busyPct: 100 - idlePct, showsBefore: Math.min(before.at, after.at - MIN_WINDOW_MS) };
}
