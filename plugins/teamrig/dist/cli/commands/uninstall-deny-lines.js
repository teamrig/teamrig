import { extname, join } from 'node:path';
import { writeTextWithBackup } from "../../config/load.js";
import { isUnsupported } from "../../ports/host/index.js";
import { installRecordPath, readInstallRecord, saveInstallRecord, withDenyLines } from "../install-record.js";
import { RefusedError } from "../runtime.js";
import { denyBackupName } from "./install-deny-lines.js";
/** Reads the record and each file it names, planning the removals before anything is written. */
export async function denyRemovals(runtime, kitHome) {
    const record = await readInstallRecord(runtime.files, installRecordPath(kitHome));
    const removals = [];
    for (const shipped of Object.values(runtime.shippedHosts)) {
        const { permissions } = shipped.ports({ env: runtime.env, platform: runtime.platform });
        if (isUnsupported(permissions))
            continue;
        const { edit } = permissions.denyRules;
        const file = permissions.denyRules.addTo(runtime.userHome);
        const recorded = record.deny.get(file);
        if (edit === undefined || recorded === undefined)
            continue;
        const backupName = denyBackupName(permissions);
        const text = await runtime.files.read(file);
        if (text === undefined) {
            removals.push({ file, text: undefined, removed: 0, backupName });
            continue;
        }
        const answer = edit.remove(text, recorded);
        if (!answer.ok) {
            throw new RefusedError(`teamrig kit uninstall: ${file}: ${answer.problem}; nothing removed`);
        }
        const removed = recorded.filter((line) => {
            const one = edit.remove(text, [line]);
            return one.ok && one.value !== text;
        }).length;
        removals.push({ file, text: answer.value, removed, backupName });
    }
    return { removals, record };
}
/** The line a preview prints for one file. */
export function denyRemovalPreview(removal, preview) {
    return removal.removed === 0 ? `UNCHANGED ${removal.file}: it holds none of the deny lines install added` : `${preview} ${removal.file}: deny lines removed ${removal.removed}`;
}
/**
 * Writes each file that held recorded lines, its old copy kept in the kit's backups folder, then drops every planned
 * file from the record, the record removed once it names nothing. The files go first: a run stopped between them
 * leaves a record naming lines no longer there, which the next run only drops.
 */
export async function removeDenyLines(runtime, kitHome, plan) {
    let record = plan.record;
    for (const removal of plan.removals) {
        if (removal.text !== undefined && removal.removed > 0) {
            const target = { configPath: removal.file, backupsDir: join(kitHome, 'backups'), backupName: removal.backupName };
            const backup = await writeTextWithBackup(runtime.files, target, removal.text, runtime.clock, extname(removal.file));
            runtime.out.stdout(`WROTE ${removal.file}: deny lines removed ${removal.removed}; the old file is at ${backup}`);
        }
        record = withDenyLines(record, removal.file, []);
    }
    if (plan.removals.length === 0)
        return;
    await saveInstallRecord(runtime.files, installRecordPath(kitHome), record);
}
