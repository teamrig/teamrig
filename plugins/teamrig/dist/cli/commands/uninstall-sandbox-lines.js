import { extname, join } from 'node:path';
import { writeTextWithBackup } from "../../config/load.js";
import { isUnsupported } from "../../ports/host/index.js";
import { installRecordPath, readInstallRecord, saveInstallRecord, withoutSandboxChanges } from "../install-record.js";
import { RefusedError } from "../runtime.js";
import { sandboxBackupName } from "./install-sandbox-lines.js";
/** Reads the record and each host config file it names, planning the restores before anything is written. */
export async function sandboxRestores(runtime, kitHome) {
    const record = await readInstallRecord(runtime.files, installRecordPath(kitHome));
    const restores = [];
    for (const shipped of Object.values(runtime.shippedHosts)) {
        const { launcher } = shipped.ports({ env: runtime.env, platform: runtime.platform });
        const configPins = isUnsupported(launcher) ? undefined : launcher.configPins;
        if (configPins?.restore === undefined)
            continue;
        const file = configPins.ownFile(runtime.userHome);
        const changes = record.sandbox.get(file);
        if (changes === undefined)
            continue;
        const backupName = sandboxBackupName(shipped.name);
        const text = await runtime.files.read(file);
        if (text === undefined) {
            restores.push({ file, text: undefined, kept: [], put: [], gone: true, backupName });
            continue;
        }
        const answer = configPins.restore(text, changes);
        if (!answer.ok) {
            throw new RefusedError(`teamrig kit uninstall: ${file}: ${answer.problem}; nothing removed`);
        }
        restores.push({ file, text: answer.text, kept: answer.kept, put: answer.put, gone: false, backupName });
    }
    return restores;
}
/** The lines a preview prints for one file: none for a file that is gone. */
export function sandboxRestorePreview(restore, preview) {
    if (restore.gone)
        return [];
    const lines = restore.text === undefined ? [] : [`${preview} ${restore.file}: the sandbox settings install changed put back`, ...putLines(restore)];
    if (restore.kept.length > 0)
        lines.push(keptLine(restore));
    if (lines.length === 0)
        lines.push(`UNCHANGED ${restore.file}: it holds none of the sandbox settings install changed`);
    return lines;
}
/** One line per setting put back, so the person sees each value a run writes into their own file before and after. */
function putLines(restore) {
    return restore.put.map(({ key, from, to }) => `  ${key}: ${from} -> ${to ?? 'unset'}`);
}
function keptLine(restore) {
    return `UNCHANGED ${restore.file}: ${restore.kept.join(', ')} changed since install, so ${restore.kept.length === 1 ? 'it stays' : 'they stay'}: set ${restore.kept.length === 1 ? 'it' : 'them'} back by hand`;
}
/**
 * Writes each file whose settings go back, its old copy kept in the kit's backups folder, names each setting that
 * stays, then drops every planned file from the record, read again here since the steps before wrote it. The files go
 * first: a run stopped between them leaves a record naming settings already back, which the next run only drops.
 */
export async function restoreSandboxLines(runtime, kitHome, plan) {
    for (const restore of plan) {
        if (restore.text !== undefined) {
            const target = { configPath: restore.file, backupsDir: join(kitHome, 'backups'), backupName: restore.backupName };
            const backup = await writeTextWithBackup(runtime.files, target, restore.text, runtime.clock, extname(restore.file));
            runtime.out.stdout(`WROTE ${restore.file}: the sandbox settings install changed put back; the old file is at ${backup}`);
            for (const line of putLines(restore))
                runtime.out.stdout(line);
        }
        if (restore.kept.length > 0)
            runtime.out.stdout(keptLine(restore));
    }
    if (plan.length === 0)
        return;
    const path = installRecordPath(kitHome);
    const record = plan.reduce((left, { file }) => withoutSandboxChanges(left, file), await readInstallRecord(runtime.files, path));
    await saveInstallRecord(runtime.files, path, record);
}
