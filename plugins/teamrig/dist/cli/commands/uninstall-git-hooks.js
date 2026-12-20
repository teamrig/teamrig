import { KIT_NAME } from "../../core/home.js";
import { withoutBlock } from "../../git-hooks/hook-block.js";
import { NEW_SCRIPT_MODE } from "../../git-hooks/hooks-place.js";
import { installRecordPath, readInstallRecord, saveInstallRecord, withHookBlock } from "../install-record.js";
/** Reads the record and each hook script it names, planning the removals before anything is written. */
export async function hookRemovals(runtime, kitHome) {
    const record = await readInstallRecord(runtime.files, installRecordPath(kitHome));
    const removals = [];
    for (const [file, recorded] of record.hooks) {
        const text = await runtime.files.read(file);
        removals.push({ file, removal: text === undefined ? { kind: 'gone' } : withoutBlock(text, recorded) });
    }
    return removals;
}
/** The line a preview prints for one script; undefined for a script that is gone. */
export function hookRemovalPreview({ file, removal }, preview) {
    switch (removal.kind) {
        case 'gone':
            return undefined;
        case 'absent':
            return `UNCHANGED ${file}: it holds no block of ${KIT_NAME}'s hook lines`;
        case 'edited':
            return edited(file);
        case 'removed':
            return `${preview} ${file}: ${removal.text === undefined ? `removed, as install made it and only its shebang is left` : `${KIT_NAME}'s hook lines removed`}`;
    }
}
function edited(file) {
    return `UNCHANGED ${file}: its block of ${KIT_NAME}'s hook lines was changed since install, so it stays: take it out by hand`;
}
/**
 * Takes each planned block out, the script's mode put back after the write (the write leaves a new file's mode), and
 * drops every planned script from the record, read again here since the deny lines step wrote it. A script left as
 * it was is named; one whose mode could not be set back is named and makes the run fail, its block already out.
 * Returns false when any mode could not be set.
 */
export async function removeHookBlocks(runtime, kitHome, plan) {
    let done = true;
    for (const { file, removal } of plan) {
        if (removal.kind === 'edited') {
            runtime.out.stdout(edited(file));
        }
        else if (removal.kind === 'removed') {
            done = (await removeBlock(runtime, file, removal.text)) && done;
        }
    }
    if (plan.length === 0)
        return done;
    const path = installRecordPath(kitHome);
    const record = plan.reduce((left, { file }) => withHookBlock(left, file, undefined), await readInstallRecord(runtime.files, path));
    await saveInstallRecord(runtime.files, path, record);
    return done;
}
/** Writes one script without its block, or removes it when `text` is undefined; false when its mode was not set back. */
async function removeBlock(runtime, file, text) {
    if (text === undefined) {
        await runtime.files.remove(file);
        runtime.out.stdout(`REMOVED ${file}: install made it and only its shebang was left`);
        return true;
    }
    const mode = (await runtime.gitHooks.mode(file)) ?? NEW_SCRIPT_MODE;
    await runtime.files.write(file, text);
    if (!(await runtime.gitHooks.setMode(file, mode))) {
        runtime.out.stdout(`FAILED ${file}: ${KIT_NAME}'s hook lines are out, but its mode could not be set back to ${mode.toString(8)}, and git runs no hook script it may not execute`);
        return false;
    }
    runtime.out.stdout(`WROTE ${file}: ${KIT_NAME}'s hook lines removed`);
    return true;
}
