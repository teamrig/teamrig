import { join } from 'node:path';
import { KIT_NAME } from "../../core/home.js";
import { KIT_MARKETPLACE } from "../../kit/kit-marketplace.js";
import { findProgram } from "../../open/host-program.js";
import { isUnsupported } from "../../ports/host/index.js";
import { runSteps } from "../../update/runner.js";
import { noPositionals } from "../args.js";
import { pluginRootOf } from "../plugin-root.js";
import { EXIT, RefusedError } from "../runtime.js";
import { hooksSetupLines } from "./setup-hooks.js";
import { skillsSetupLines } from "./setup-skills.js";
/** `setup hosts [--yes]`. */
export async function hosts(args, runtime) {
    noPositionals(args);
    const write = args.switches.has('yes');
    const team = args.common.get('team');
    let failed = false;
    for (const shipped of Object.values(runtime.shippedHosts)) {
        const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
        const outcome = await hostSetup(runtime, shipped.name, ports, write, team);
        outcome.lines.forEach((line) => runtime.out.stdout(line));
        failed ||= outcome.failed;
    }
    return failed ? EXIT.failed : EXIT.ok;
}
function skipped(name, why) {
    return { lines: [`SKIPPED ${name}: ${why}`], failed: false };
}
/**
 * Sets teamrig up in one host: through its plugin where it installs one, else in the person's own files it keeps. A
 * host with no session launcher yet names no program to look for on PATH, so the hooks and skills it keeps in the
 * person's own files are set up all the same, and only a host that keeps none is skipped.
 */
export async function hostSetup(runtime, name, ports, write, team) {
    const { launcher, plugin } = ports;
    if (isUnsupported(launcher)) {
        if (!isUnsupported(ports.userHooks) || !isUnsupported(ports.pluginSkills)) {
            return ownFilesSetup(runtime, name, ports, write, team);
        }
        return skipped(name, `${launcher.notice}; set it up by hand with setup hooks --host and setup skills --host where it keeps those files`);
    }
    const found = await findProgram({ env: runtime.env, platform: runtime.platform, probe: runtime.probe, files: runtime.files, node: runtime.self.node }, launcher.program);
    if (found.kind === 'missing') {
        return skipped(name, `${launcher.program} is not on PATH`);
    }
    const program = { found: found.program, name: launcher.program };
    if (!isUnsupported(plugin) && plugin.installSteps !== undefined) {
        return pluginSetup(runtime, name, ports, plugin, program, write);
    }
    return ownFilesSetup(runtime, name, ports, write, team);
}
/** Installs teamrig's plugin through the host's own program, unless its plugin list already holds teamrig. */
async function pluginSetup(runtime, name, ports, plugin, program, write) {
    const folder = isUnsupported(ports.paths) ? undefined : ports.paths.pluginsFolder(runtime.userHome);
    const read = async (file) => (folder === undefined ? '' : ((await runtime.files.read(join(folder, file))) ?? ''));
    const install = (plugin.installs(await read(plugin.listFile)) ?? []).find((each) => each.plugin === KIT_NAME);
    const runLine = (step) => [program.name, ...step].join(' ');
    if (install !== undefined) {
        const update = plugin.updateSteps(install.plugin, install.marketplace).map((step) => `  NOTE to update it: ${runLine(step)}`);
        return { lines: [`UNCHANGED ${name}: ${KIT_NAME} ${install.version} is installed`, ...update], failed: false };
    }
    const steps = plugin.installSteps?.(await read(plugin.marketplacesFile), KIT_NAME, KIT_MARKETPLACE.name, KIT_MARKETPLACE.repository) ?? [];
    const source = `from the ${KIT_MARKETPLACE.name} marketplace (${KIT_MARKETPLACE.repository})`;
    if (!write) {
        return { lines: [`PREVIEW nothing run (add --yes to run) ${name}: installs ${KIT_NAME} ${source}`, ...steps.map((step) => `  RUN ${runLine(step)}`)], failed: false };
    }
    const outcome = await runSteps({ hooks: runtime.hooks, env: runtime.env, program: program.found, name: program.name, cwd: runtime.userHome }, steps);
    if (!outcome.ok) {
        return { lines: [`FAILED ${name}: ${outcome.step}${outcome.said === '' ? '' : `: ${outcome.said.slice(0, 300)}`}`], failed: true };
    }
    return { lines: [`INSTALLED ${name}: ${KIT_NAME} ${source}; a new session runs it`], failed: false };
}
/** Puts teamrig's hooks and skills into the person's own files of a host that loads no plugin, as far as it keeps them. */
async function ownFilesSetup(runtime, name, ports, write, team) {
    const { userHooks, pluginSkills } = ports;
    if (isUnsupported(userHooks) && isUnsupported(pluginSkills)) {
        return skipped(name, 'it installs no plugin teamrig can name, and keeps no hooks file or skills folder of yours teamrig writes into');
    }
    // The hooks' lines stay when the skills then refuse, as what was written by then stays written.
    const done = [];
    try {
        const pluginRoot = pluginRootOf(runtime, 'setup hosts');
        if (!isUnsupported(userHooks)) {
            done.push(...(await hooksSetupLines(runtime, userHooks, pluginRoot, write, team)));
        }
        if (!isUnsupported(pluginSkills)) {
            done.push(...(await skillsSetupLines(runtime, pluginSkills, pluginRoot, write)));
        }
        return { lines: [`SETUP ${name}: teamrig's hooks and skills in your own files`, ...indented(done)], failed: false };
    }
    catch (error) {
        if (error instanceof RefusedError) {
            return { lines: [`FAILED ${name}: ${error.message}`, ...indented(done)], failed: true };
        }
        throw error;
    }
}
function indented(lines) {
    return lines.map((line) => `  ${line}`);
}
