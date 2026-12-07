import { join } from 'node:path';
import { stringField } from "../core/guards.js";
import { parseObject, recordVersion, VERSION_FIELD } from "../core/jsonl.js";
import { LockBusyError } from "../core/lock.js";
import { isKitChannel } from "./kit-release.js";
/**
 * The person's choice whether a session start installs the newest verified release of a kit channel by itself
 * (`teamrig kit auto-update`, T6180): one record in the kit home, so it holds for that person on that machine, for
 * every team and every AI CLI. Off unless the record says on; only the person's own command writes it, as a settings
 * writer (src/core/settings-writers.ts), and it is among the install's read-only marked files between those writes.
 */
/** `auto-update.json`'s format; a field added to it raises this. */
export const KIT_AUTO_UPDATE_FORMAT = 1;
/** The record: `<kit home>/auto-update.json`. */
export function kitAutoUpdatePath(kitHome) {
    return join(kitHome, 'auto-update.json');
}
const OFF = { kind: 'off' };
/** The person's choice; no record is off, and a malformed one is told apart so the caller can say it reads as off. */
export async function readKitAutoUpdate(files, kitHome) {
    const path = kitAutoUpdatePath(kitHome);
    const text = await files.read(path);
    if (text === undefined)
        return OFF;
    const record = parseObject(text.trim());
    if (record === undefined || recordVersion(record) !== KIT_AUTO_UPDATE_FORMAT)
        return { kind: 'malformed', path };
    const on = record['on'];
    if (on === false)
        return OFF;
    const channel = stringField(record, 'channel');
    return on === true && channel !== undefined && isKitChannel(channel) ? { kind: 'on', channel } : { kind: 'malformed', path };
}
/** Two choices are the same. */
export function sameKitAutoUpdate(a, b) {
    return a.kind === b.kind && (a.kind !== 'on' || b.kind !== 'on' || a.channel === b.channel);
}
/** The record's text for a choice. */
function recordText(setting) {
    const fields = setting.kind === 'on' ? { on: true, channel: setting.channel } : { on: false };
    return `${JSON.stringify({ [VERSION_FIELD]: KIT_AUTO_UPDATE_FORMAT, ...fields }, null, 2)}\n`;
}
/** Writes the choice under the install lock, unless the record already holds it. */
export async function writeKitAutoUpdate(ports, setting) {
    try {
        return await ports.lock.run(async () => {
            const previous = await readKitAutoUpdate(ports.files, ports.kitHome);
            if (sameKitAutoUpdate(previous, setting))
                return { kind: 'unchanged' };
            await ports.files.write(kitAutoUpdatePath(ports.kitHome), recordText(setting));
            return { kind: 'written', previous };
        });
    }
    catch (error) {
        if (error instanceof LockBusyError)
            return { kind: 'busy' };
        throw error;
    }
}
/** How a line names a choice: `on, the preview channel`, `off`, or a malformed record read as off. */
export function kitAutoUpdateText(state) {
    switch (state.kind) {
        case 'on':
            return `on, the ${state.channel} channel`;
        case 'off':
            return 'off';
        case 'malformed':
            return `off (${state.path} is malformed, so it reads as off)`;
    }
}
