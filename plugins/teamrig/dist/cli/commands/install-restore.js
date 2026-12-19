import { EXIT } from "../runtime.js";
import { indentedRun } from "./install-indent.js";
import { installRestore, noLogonReason } from "./restore-install.js";
/**
 * `teamrig install`'s restore step: the logon check and the Start-menu shortcut that bring the sessions back after a
 * crash or reboot, as `restore install` sets them up, its lines under the step's. They belong to the machine, not to
 * an AI CLI, so the step runs once; on a system with no logon entry teamrig can set it says n/a with the reason and
 * what to run instead. A step that fails names itself and what was done before it, and fails the install.
 */
export async function restoreStep(runtime, write) {
    runtime.out.stdout('STEP restore');
    if (runtime.restore.logon === undefined) {
        runtime.out.stdout(`  n/a this machine: ${noLogonReason(runtime, 'set up')}`);
        return EXIT.ok;
    }
    return indentedRun(runtime, (indented) => installRestore(indented, write));
}
