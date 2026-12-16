import { join, posix, win32 } from 'node:path';
import { formatConfig, writeConfigWithBackup, writeTextWithBackup } from "../../config/load.js";
import { errorMessage } from "../../core/guards.js";
import { hookLauncher, hookLauncherProblem } from "../../kit/hook-launcher.js";
import { resolveKitHome } from "../../core/home.js";
import { noPositionals, requiredFlag } from "../args.js";
import { readUserSettings } from "../user-settings.js";
import { teamInstructionNamesOf, userHooksHostId, userHooksOf } from "../host.js";
import { teamHostsOf } from "../team-hosts.js";
import { pluginRootOf } from "../plugin-root.js";
import { EXIT, RefusedError } from "../runtime.js";
/**
 * `setup hooks --host <name> [--yes]`: puts teamrig's hooks into the person's own hooks file of a host that loads no
 * plugin's hooks (its adapter names the file), beside the person's own handlers, which stay. teamrig's earlier
 * handlers are replaced, so the same command rewrites lines an older release wrote. A host whose lines run the kit
 * launcher (`kitLauncher`, Codex) gets lines naming `<kit home>/bin/teamrig.mjs` and no version, so an update
 * leaves them as they are; the run is refused before any write until the kit home holds an intact current version and
 * its launcher, and while the team the run is for does not list in `hosts` the host the lines name (each hook run
 * naming an unlisted host is refused). Without --yes it only counts what would be inserted, unchanged, changed and removed; with it, the old
 * file is kept in the kit's backups folder first. It never writes the host's trust in a handler: the person gives that
 * in the host, after every write. A setting the hooks need
 * in the host's own config file (the adapter's `configLines`, such as a host's interactive shells off) is set the
 * same way, every other line kept, the old file backed up; any file it cannot edit refuses the run before a write.
 * A set of config files the host layers over its main one (the adapter's `configFileSets`, such as Codex's
 * `<name>.config.toml` profiles) is edited file by file the same way; none is created. The setting that makes the
 * host read the instruction files of the team's other hosts (the adapter's `instructionLines`, a fallback file
 * list in its config) is written the same way, in one plan with the hooks' own setting where both are in one file.
 */
/** The plugin's own hooks file, below its root. */
const PLUGIN_HOOKS = ['hooks', 'hooks.json'];
/** A host config file's backup keeps its original's text whatever its format, so it takes no format's extension. */
const CONFIG_BACKUP_EXTENSION = '.bak';
/** `setup hooks --host <name> [--yes]`. */
export async function hooks(args, runtime) {
    noPositionals(args);
    const port = userHooksOf(runtime, requiredFlag(args.flags, 'host'));
    const pluginRoot = pluginRootOf(runtime, 'setup hooks');
    const lines = await hooksSetupLines(runtime, port, pluginRoot, args.switches.has('yes'), args.flags.get('team') ?? args.common.get('team'));
    lines.forEach((line) => runtime.out.stdout(line));
    return EXIT.ok;
}
/**
 * Sets teamrig's hooks into the host's hooks file `port` names (with `write`; else previews), and returns the lines
 * saying what it found or did, so `setup hosts` can show them under the host's own line. Throws RefusedError, nothing
 * written, as `setup hooks` refuses.
 */
export async function hooksSetupLines(runtime, port, pluginRoot, write, team) {
    const plan = await planHooksSetup(runtime, port, pluginRoot, team);
    const { target, kit, unlisted, answer, configs } = plan;
    if (write && kit.problem !== undefined) {
        throw new RefusedError(`${kit.problem}; nothing written`);
    }
    if (write && unlisted !== undefined) {
        throw new RefusedError(`${unlisted}; nothing written`);
    }
    if (!answer.ok) {
        throw new RefusedError(`${answer.problem}; nothing written`);
    }
    // Every file is checked before any is written, so a refusal leaves the hooks and the config as they were.
    if (!configs.ok) {
        throw new RefusedError(`${configs.file}: ${configs.problem}; nothing written`);
    }
    const { file, counts, skipped } = answer.value;
    const counted = `inserted ${counts.inserted}, unchanged ${counts.unchanged}, changed ${counts.changed}, removed ${counts.removed}`;
    const lines = [];
    if (file === undefined) {
        lines.push(`UNCHANGED ${target}: teamrig's hooks are already in it (${counted})`);
    }
    else if (!write) {
        lines.push(`PREVIEW nothing written (add --yes to write) ${target}: ${counted}`);
    }
    else {
        const backup = await written(runtime, target, plan.existed, port.host, file);
        lines.push(`WROTE ${target}: ${counted}${backup === undefined ? '' : `; the old file is at ${backup}`}`);
    }
    for (const config of configs.plans) {
        lines.push(await configWritten(runtime, config, port.host, write));
    }
    lines.push(...[...skipped, ...configs.skipped].map((line) => `  SKIPPED ${line}`));
    if (kit.problem !== undefined) {
        lines.push(`  NOTE --yes is refused until the kit home can run these lines: ${kit.problem}`);
    }
    if (unlisted !== undefined) {
        lines.push(`  NOTE --yes is refused until the team lists the host: ${unlisted}`);
    }
    if (file !== undefined) {
        lines.push(...port.afterWrite.map((line) => `  NOTE ${line}`));
    }
    return lines;
}
function pathOf(runtime) {
    return runtime.platform === 'win32' ? win32 : posix;
}
/**
 * Plans `setup hooks` for the host whose hooks file `port` names, with the plugin installed at `pluginRoot`, for the
 * team `team` names (the run's own team when undefined). Reads only. A missing or broken plugin hooks file refuses,
 * as nothing can be planned from it.
 */
export async function planHooksSetup(runtime, port, pluginRoot, team) {
    const path = pathOf(runtime);
    const source = await pluginHooks(runtime, path.join(pluginRoot, ...PLUGIN_HOOKS));
    const target = port.file(runtime.userHome);
    const current = await readUserSettings(runtime, target);
    const kit = await launcherOf(runtime, port.kitLauncher !== undefined);
    const hostId = userHooksHostId(runtime, port.host);
    const teamHosts = await teamHostsOf(runtime, team);
    const unlisted = unlistedHost(hostId, teamHosts);
    const answer = port.merge(current.json, source, pluginRoot, kit.launcher, runtime.self.node);
    const instructions = port.instructionLines?.(teamInstructionNamesOf(runtime, teamHosts, hostId)) ?? [];
    return { target, existed: current.exists, kit, unlisted, answer, configs: await allConfigPlans(runtime, port, instructions, path) };
}
async function allConfigPlans(runtime, port, instructions, path) {
    const sets = await fileSetPlans(runtime, port.configFileSets ?? [], path);
    if (!sets.ok) {
        return sets;
    }
    const main = await configPlans(runtime, [...port.configLines, ...instructions]);
    return main.ok ? { ok: true, plans: [...main.plans, ...sets.plans], skipped: sets.skipped } : main;
}
/**
 * Why the team this run is for cannot run the lines: each names `--host <id>`, and a hook run naming a host the team's
 * `hosts` does not list is refused (host-choice.ts), so every handler would exit 2 in its sessions. Undefined when no
 * team config loads (a first install, `listed` undefined) or the host is no shipped adapter, whose lines name no id.
 */
function unlistedHost(hostId, listed) {
    if (hostId === undefined) {
        return undefined;
    }
    if (listed === undefined || listed.includes(hostId)) {
        return undefined;
    }
    return `the team's hosts (${listed.join(', ')}) does not list ${hostId}, which these lines name, so each would be refused in its sessions: add ${hostId} to hosts in the team config first`;
}
/**
 * The kit launcher a host's lines run, for a host whose lines run it; none for one whose lines name the plugin folder.
 * Its problem refuses a write while the kit home cannot run a line, as the launcher would block every guard event; a
 * preview still shows the lines, so an install that fills the kit home next (the install script previews first) can
 * show its whole plan.
 */
async function launcherOf(runtime, runsLauncher) {
    if (!runsLauncher) {
        return {};
    }
    const kitHome = resolveKitHome(runtime.env, runtime.userHome);
    const problem = await hookLauncherProblem(runtime.files, kitHome);
    const launcher = hookLauncher(kitHome);
    return problem === undefined ? { launcher } : { launcher, problem };
}
async function pluginHooks(runtime, file) {
    const text = await runtime.files.read(file);
    if (text === undefined) {
        throw new RefusedError(`the plugin's hooks file ${file} is missing; nothing written`);
    }
    try {
        const parsed = JSON.parse(text);
        return parsed;
    }
    catch (error) {
        throw new RefusedError(`the plugin's hooks file ${file} is not valid JSON (${errorMessage(error)}); nothing written`);
    }
}
const MAIN_CONFIG_LABEL = 'config';
/**
 * One plan per config file, its settings applied in turn to the text the one before left: two settings in one file
 * (the hooks' own and the instruction files', T5577) each planned from the file on disk would have the second write
 * drop the first.
 */
async function configPlans(runtime, lines) {
    const byFile = new Map();
    for (const config of lines) {
        const file = config.file(runtime.userHome);
        byFile.set(file, [...(byFile.get(file) ?? []), config]);
    }
    const plans = [];
    for (const [file, settings] of byFile) {
        const current = await runtime.files.read(file);
        const plan = configPlan(file, settings.map((config) => config.setting).join('; '), current, mergedInTurn(current ?? '', settings), MAIN_CONFIG_LABEL);
        if (!plan.ok) {
            return plan;
        }
        plans.push(plan.plan);
    }
    return { ok: true, plans, skipped: [] };
}
/** `current` with each setting merged into what the one before left; undefined text when none changes it. */
function mergedInTurn(current, settings) {
    let text = current;
    let changed = false;
    for (const config of settings) {
        const answer = config.merge(text);
        if (!answer.ok) {
            return answer;
        }
        if (answer.text !== undefined) {
            text = answer.text;
            changed = true;
        }
    }
    return { ok: true, text: changed ? text : undefined };
}
function configPlan(file, setting, current, answer, backupLabel) {
    if (!answer.ok) {
        return { ok: false, file, problem: answer.problem };
    }
    return { ok: true, plan: { file, setting, existed: current !== undefined, text: answer.text, backupLabel } };
}
/**
 * Each set's files as they are in its folder, by name: plans for the plain ones; the matching entries that are no plain
 * file (a link, a folder) are skipped, as an atomic write would replace a link, so none is written.
 */
async function fileSetPlans(runtime, sets, path) {
    const plans = [];
    const skipped = [];
    for (const set of sets) {
        const folder = set.folder(runtime.userHome);
        for (const name of (await runtime.files.list(folder)).filter((entry) => set.holds(entry)).toSorted()) {
            const file = path.join(folder, name);
            if (!(await runtime.files.isPlainFile(file))) {
                skipped.push(`${file}: not a plain file, so teamrig leaves it as it is; set ${set.setting} in it by hand`);
                continue;
            }
            const current = await runtime.files.read(file);
            if (current === undefined) {
                continue;
            }
            const plan = configPlan(file, set.setting, current, set.merge(current), name);
            if (!plan.ok) {
                return plan;
            }
            plans.push(plan.plan);
        }
    }
    return { ok: true, plans, skipped };
}
/** Writes one config file's setting with --yes (keeping the old file first), and says what it found or did. */
async function configWritten(runtime, plan, host, write) {
    if (plan.text === undefined) {
        return `UNCHANGED ${plan.file}: it already sets ${plan.setting}`;
    }
    if (!write) {
        return `PREVIEW nothing written (add --yes to write) ${plan.file}: sets ${plan.setting}`;
    }
    if (!plan.existed) {
        await runtime.files.write(plan.file, plan.text);
        return `WROTE ${plan.file}: sets ${plan.setting}`;
    }
    const backupsDir = join(resolveKitHome(runtime.env, runtime.userHome), 'backups');
    const backup = await writeTextWithBackup(runtime.files, { configPath: plan.file, backupsDir, backupName: `${host}-${plan.backupLabel}` }, plan.text, runtime.clock, CONFIG_BACKUP_EXTENSION);
    return `WROTE ${plan.file}: sets ${plan.setting}; the old file is at ${backup}`;
}
/** Writes the merged file, keeping the old one first when there was one; returns where it was kept. */
async function written(runtime, target, existed, host, file) {
    if (!existed) {
        await runtime.files.write(target, formatConfig(file));
        return undefined;
    }
    const backupsDir = join(resolveKitHome(runtime.env, runtime.userHome), 'backups');
    return writeConfigWithBackup(runtime.files, { configPath: target, backupsDir, backupName: `${host}-hooks` }, file, runtime.clock);
}
