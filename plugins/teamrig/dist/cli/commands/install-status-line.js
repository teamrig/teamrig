import { resolveKitHome } from "../../core/home.js";
import { isUnsupported } from "../../ports/host/index.js";
import { launcherPath } from "../../statusline/launcher.js";
import { underRecordLockWhen } from "../launcher-record-lock.js";
import { RefusedError, EXIT } from "../runtime.js";
import { settingsTargetFor } from "../user-settings.js";
import { hostPresence } from "./setup-hosts.js";
import { launcherWriteLines, launcherWriteOf, settingsChangeLine, settingsChangeOf, writeLauncher, writeSettingsChange, } from "./statusline.js";
/**
 * `teamrig install`'s status line step: each chosen AI CLI on this machine that draws a status line gets teamrig's,
 * in front of the one the person already had, as `statusline install` does for the running one. The launcher they all
 * run is written once, before any settings name it, and only when some AI CLI will run it. A host that draws none, or
 * whose folders teamrig does not know, says n/a with its reason; a status line the host cannot chain (its own port
 * refuses it) is left to the person in a NOTE, never a failure. With `write` it takes the launcher record's lock, as
 * the session-start refresh rewrites the same launcher; without it, it writes nothing.
 */
export async function statusLineStep(runtime, hosts, write) {
    runtime.out.stdout('STEP status line');
    const kitHome = resolveKitHome(runtime.env, runtime.userHome);
    return underRecordLockWhen(write, runtime, kitHome, async () => {
        const launcher = launcherPath(kitHome);
        const outcomes = [];
        const changes = [];
        for (const shipped of hosts) {
            const looked = await lookedHost(runtime, shipped, launcher);
            if (looked.kind === 'change') {
                changes.push(looked.change);
            }
            else if (looked.kind === 'outcome') {
                outcomes.push(looked.outcome);
            }
        }
        const launcherWrite = changes.length === 0 ? undefined : await launcherWriteOf(runtime, kitHome);
        if (launcherWrite !== undefined) {
            const lines = launcherWriteLines(launcherWrite).map((line) => `  ${line}`);
            if (write) {
                await writeLauncher(runtime, launcherWrite);
            }
            outcomes.unshift({ lines: [write ? 'WROTE the status line launcher every AI CLI runs' : 'PREVIEW nothing written (add --yes to write) the status line launcher every AI CLI runs', ...lines], failed: false });
        }
        for (const change of changes) {
            outcomes.push(await settingsOutcome(runtime, change, write));
        }
        if (outcomes.length === 0) {
            outcomes.push({ lines: ['SKIPPED the status line: no AI CLI was found on this machine'], failed: false });
        }
        outcomes.forEach((outcome) => outcome.lines.forEach((line) => runtime.out.stdout(`  ${line}`)));
        return outcomes.some((outcome) => outcome.failed) ? EXIT.failed : EXIT.ok;
    });
}
async function lookedHost(runtime, shipped, launcher) {
    const { name } = shipped;
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    if ((await hostPresence(runtime, ports)).kind === 'absent') {
        return { kind: 'absent' };
    }
    const { statusLine, paths } = ports;
    if (isUnsupported(statusLine)) {
        return said(`n/a ${name}: ${statusLine.notice}`, false);
    }
    if (isUnsupported(paths)) {
        return said(`n/a ${name}: ${paths.notice}`, false);
    }
    try {
        const planned = await settingsChangeOf(runtime, statusLine, settingsTargetFor(runtime, paths), (json) => statusLine.install(json, launcher));
        if (!planned.ok) {
            return said(`NOTE ${name}: ${planned.problem}; teamrig's status line is left to you`, false);
        }
        return { kind: 'change', change: { name, change: planned.value } };
    }
    catch (error) {
        if (error instanceof RefusedError) {
            return said(`FAILED ${name}: ${error.message}`, true);
        }
        throw error;
    }
}
function said(line, failed) {
    return { kind: 'outcome', outcome: { lines: [line], failed } };
}
async function settingsOutcome(runtime, named, write) {
    const { name, change } = named;
    const where = change.target.settingsPath;
    const line = settingsChangeLine(change);
    if (line === undefined) {
        return { lines: [`UNCHANGED ${name}: teamrig is already the status line in ${where}`], failed: false };
    }
    if (!write) {
        return { lines: [`PREVIEW nothing written (add --yes to write) ${name}: teamrig becomes the status line`, `  ${line}`], failed: false };
    }
    const backup = await writeSettingsChange(runtime, change);
    const kept = backup === undefined ? '' : `; the old settings file is at ${backup}`;
    return { lines: [`INSTALLED ${name}: teamrig is the status line in ${where}; a new session shows it${kept}`], failed: false };
}
