import { errorMessage } from "../../core/guards.js";
import { resolveKitHome } from "../../core/home.js";
import { KIT_VERSION } from "../../core/version.js";
import { restoreLaunchers, restorePlan } from "../../restore/install-plan.js";
import { lowerRecordSteps, surveyRecordSteps } from "../../restore/launcher-refresh.js";
import { RESTORE_SHORTCUT_NAME, shortcutLine, shortcutsToRemove } from "../../restore/shortcut.js";
import { noPositionals } from "../args.js";
import { underRecordLock, underRecordLockWhen } from "../launcher-record-lock.js";
import { EXIT, RefusedError } from "../runtime.js";
/** `restore install [--yes]`. */
export async function restoreInstall(args, runtime) {
    noPositionals(args);
    return installRestore(runtime, args.switches.has('yes'));
}
/**
 * The restore install itself, for `restore install` and `teamrig install`'s restore step: with `write` it takes the
 * steps under the launcher record's lock, else it shows them.
 */
export async function installRestore(runtime, write) {
    const machine = machineOf(runtime, 'set up');
    return underRecordLockWhen(write, runtime, machine.kitHome, async () => {
        const { steps, unchanged, after } = await restorePlan(machine, 'install');
        const now = runtime.clock.now();
        const lower = steps.length === 0 ? [] : await lowerRecordSteps(machine.files, machine.kitHome, KIT_VERSION, now);
        return apply(write, runtime, [...lower, ...steps, ...(await surveyRecordSteps(machine.files, machine.kitHome, after, now))], unchanged);
    });
}
/** `restore uninstall [--yes]`. */
export async function restoreUninstall(args, runtime) {
    noPositionals(args);
    const { logon, shortcuts, kitHome } = machineOf(runtime, 'take out');
    return underRecordLock(args, runtime, kitHome, async () => {
        const { check, run } = restoreLaunchers(kitHome);
        const before = await logon.read();
        const steps = before === undefined ? [] : [{ line: `REMOVE ${logon.where}: ${before}`, act: () => logon.remove() }];
        const unchanged = [`${logon.where}: the restore check does not run at logon`];
        const kept = [];
        if (shortcuts !== undefined) {
            const scan = await shortcuts.scan();
            const removed = shortcutsToRemove(scan, run.path);
            for (const found of removed) {
                steps.push({ line: `REMOVE ${found.path}: ${shortcutLine(found)}`, act: () => shortcuts.remove(found.path) });
            }
            for (const found of scan.found.filter((shortcut) => !removed.includes(shortcut))) {
                kept.push({ kind: 'shortcut', where: found.path, runs: shortcutLine(found) });
            }
            unchanged.push(`no ${RESTORE_SHORTCUT_NAME} runs ${run.path}`);
        }
        steps.push(...(await removeIfThere(runtime, check.path)), ...(await removeIfThere(runtime, run.path)));
        const survey = await surveyRecordSteps(runtime.files, kitHome, { registered: [], found: kept }, runtime.clock.now());
        return apply(args.switches.has('yes'), runtime, [...steps, ...survey], unchanged);
    });
}
/** The step that removes the file at `path`, none when there is none. */
async function removeIfThere(runtime, path) {
    if ((await runtime.files.read(path)) === undefined) {
        return [];
    }
    return [
        {
            line: `REMOVE ${path}`,
            act: async () => {
                await runtime.files.remove(path);
            },
        },
    ];
}
/** Shows the steps, or with --yes takes them in order; at the first that fails, says which and what was done before it. */
async function apply(write, runtime, steps, unchanged) {
    if (steps.length === 0) {
        unchanged.forEach((line) => runtime.out.stdout(`UNCHANGED ${line}`));
        return EXIT.ok;
    }
    if (!write) {
        runtime.out.stdout('PREVIEW nothing written (add --yes to write)');
        steps.forEach((step) => runtime.out.stdout(`  ${step.line}`));
        return EXIT.ok;
    }
    for (const [index, step] of steps.entries()) {
        try {
            await step.act();
        }
        catch (error) {
            const done = steps.slice(0, index);
            runtime.out.stdout(`FAILED ${step.line}: ${errorMessage(error)}`);
            runtime.out.stdout(done.length === 0 ? '  nothing was changed' : '  done before it:');
            done.forEach((before) => runtime.out.stdout(`  ${before.line}`));
            return EXIT.failed;
        }
    }
    runtime.out.stdout('WROTE the changes below');
    steps.forEach((step) => runtime.out.stdout(`  ${step.line}`));
    return EXIT.ok;
}
/** The machine's restore parts, run by this CLI's Node; refused on a system with no logon entry teamrig can set. */
function machineOf(runtime, verb) {
    const logon = runtime.restore.logon;
    if (logon === undefined) {
        throw new RefusedError(noLogonReason(runtime, verb));
    }
    return {
        files: runtime.files,
        kitHome: resolveKitHome(runtime.env, runtime.userHome),
        node: runtime.self.node,
        userHome: runtime.userHome,
        logon,
        shortcuts: runtime.restore.shortcuts,
    };
}
/** Why this machine has no logon check teamrig can `verb`, and what the person runs instead. */
export function noLogonReason(runtime, verb) {
    return `teamrig can ${verb} the logon check on Windows only so far, not on ${runtime.platform}; after a crash or reboot, run teamrig restore run`;
}
