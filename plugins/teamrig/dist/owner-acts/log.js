import { isRecord, isStringArray, stringField } from "../core/guards.js";
import { parseOwnerProofRecord } from "../owner-proof/record.js";
/**
 * The owner-act log (T7521): one line per owner-only change the owner's key signed (config set of an owner-settable
 * key, roles grant and revoke, budget setup), so a later reader can check that the team's config still holds what the
 * owner signed. The write gate alone does not hold: any process of the owner's user can edit the config by hand, and
 * can append a line here too, so a reader checks every line's proof again against its own words, never trusting it.
 */
/** The one format a line is written in; a line of any other reads as unreadable, never as a signed act. */
export const OWNER_ACT_FORMAT = 1;
const FIELDS = new Set(['v', 'at', 'act', 'ownerProof']);
/** The act a line holds, or why it is no line the commands write. */
export function parseOwnerActLine(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return 'not JSON';
    }
    if (!isRecord(value))
        return 'not a JSON object';
    if (value['v'] !== OWNER_ACT_FORMAT)
        return `format ${JSON.stringify(value['v'])}, not ${OWNER_ACT_FORMAT}`;
    const extra = Object.keys(value).find((key) => !FIELDS.has(key));
    if (extra !== undefined)
        return `unknown field "${extra}"`;
    const at = stringField(value, 'at');
    if (at === undefined || !Number.isFinite(Date.parse(at)))
        return 'no valid at';
    const act = value['act'];
    if (!isStringArray(act) || act.length === 0)
        return 'no act words';
    const ownerProof = parseOwnerProofRecord(value['ownerProof']);
    if (typeof ownerProof === 'string')
        return ownerProof;
    return { at, act, ownerProof };
}
/** Every non-blank line of the log's text, in order, each read as an act or as why it is none (numbered from 1). */
export function readOwnerActs(text) {
    const entries = [];
    text.split('\n').forEach((raw, index) => {
        const line = raw.trim();
        if (line === '')
            return;
        const parsed = parseOwnerActLine(line);
        entries.push(typeof parsed === 'string' ? { kind: 'unreadable', number: index + 1, why: parsed } : { kind: 'act', line: parsed });
    });
    return entries;
}
/** The team's owner-act log (`state/owner-acts.jsonl`), append-only. */
export class OwnerActLog {
    path;
    ports;
    constructor(ports, path) {
        this.ports = ports;
        this.path = path;
    }
    /** Every line as it stands; no file reads as no acts. */
    async read() {
        return readOwnerActs((await this.ports.files.read(this.path)) ?? '');
    }
    /**
     * Appends one whole line under the log's lock; a last line written by hand without its newline gets one first, so
     * the two never run together into one line that reads as neither.
     */
    async append(line) {
        await this.ports.mutex.run(async () => {
            const current = (await this.ports.files.read(this.path)) ?? '';
            const separator = current === '' || current.endsWith('\n') ? '' : '\n';
            await this.ports.files.append(this.path, `${separator}${JSON.stringify({ v: OWNER_ACT_FORMAT, at: line.at, act: line.act, ownerProof: line.ownerProof })}\n`);
        });
    }
}
