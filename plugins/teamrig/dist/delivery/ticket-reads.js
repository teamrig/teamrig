import { join } from 'node:path';
/**
 * The tickets the steps waiting in one process read, each file read once for all of them (T7997): a dispatcher holds a
 * hundred waiting steps, and each of them reading every other's ticket at each look cost a quarter of a core. A reader
 * says how old a read it takes; one that asks for a read of now (0) never gets an earlier one, nor one under way.
 */
export class TicketReads {
    files;
    clock;
    folders = new Map();
    constructor(files, clock) {
        this.files = files;
        this.clock = clock;
    }
    /** The text of ticket `name` in `folder`, from a read begun less than `maxAgeMs` ago, else read now; undefined when it is gone. */
    async read(folder, name, maxAgeMs) {
        const reads = this.readsOf(folder);
        const last = reads.get(name);
        if (last !== undefined && this.clock.now() - last.at < maxAgeMs) {
            return last.text;
        }
        const read = { at: this.clock.now(), text: this.files.read(join(folder, name)) };
        reads.set(name, read);
        try {
            const text = await read.text;
            if (text === undefined) {
                this.forget(reads, name, read);
            }
            return text;
        }
        catch (error) {
            this.forget(reads, name, read);
            throw error;
        }
    }
    /** Forgets the reads of the tickets in `folder` that are not in `names`, its entries now: they left the line. */
    keep(folder, names) {
        const reads = this.readsOf(folder);
        const there = new Set(names);
        for (const name of [...reads.keys()].filter((known) => !there.has(known))) {
            reads.delete(name);
        }
    }
    /** Forgets `read`, unless a later read of the ticket took its place: a ticket is gone for a moment each time it is written again. */
    forget(reads, name, read) {
        if (reads.get(name) === read) {
            reads.delete(name);
        }
    }
    readsOf(folder) {
        const known = this.folders.get(folder);
        if (known !== undefined) {
            return known;
        }
        const reads = new Map();
        this.folders.set(folder, reads);
        return reads;
    }
}
