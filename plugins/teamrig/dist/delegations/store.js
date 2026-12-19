import { createHash } from 'node:crypto';
import { foldDelegations, markChanged, markInvalid, recordFormat } from "./log.js";
/** The sha256 of a file's bytes now, in lowercase hex; null when there is no file. */
export async function sha256Of(fileBytes, path) {
    const bytes = await fileBytes.read(path);
    return bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex');
}
/** The team's delegations log (`state/delegations.jsonl`). */
export class DelegationLog {
    path;
    ports;
    constructor(ports, path) {
        this.ports = ports;
        this.path = path;
    }
    /**
     * The log folded at `now`, with each active grant whose conditions doc moved marked changed, then each still active
     * that `check` refuses marked invalid. The check is required, so no read of the log can leave it out.
     */
    async read(rules, now, check) {
        const fold = foldDelegations((await this.ports.files.read(this.path)) ?? '', rules, now);
        const hashes = new Map();
        for (const entry of fold.classes) {
            if (entry.status === 'active' && !hashes.has(entry.grant.conditions)) {
                hashes.set(entry.grant.conditions, await sha256Of(this.ports.fileBytes, entry.grant.conditions));
            }
        }
        const hashed = markChanged(fold, hashes);
        const problems = new Map();
        for (const entry of hashed.classes) {
            const problem = entry.status === 'active' ? await check(entry.grant) : undefined;
            if (problem !== undefined) {
                problems.set(entry.class, problem);
            }
        }
        return markInvalid(hashed, problems);
    }
    /**
     * Appends a record under the log's lock once `check` passes on the log as it is then, so two writers never both
     * pass on a log the other is changing. One whole line in one append; a last line written by hand without its
     * newline gets one first, so the two records never run together.
     */
    async append(record, check) {
        await this.ports.mutex.run(async () => {
            const current = (await this.ports.files.read(this.path)) ?? '';
            check(current);
            const separator = current === '' || current.endsWith('\n') ? '' : '\n';
            await this.ports.files.append(this.path, `${separator}${JSON.stringify({ v: recordFormat(record), ...record })}\n`);
        });
    }
}
