import { KIT_NAME } from "../../core/home.js";
import { isUnsupported } from "../../ports/host/index.js";
import { statusProblems } from "../../status/report.js";
import { pendingSteps } from "../../steps/pending.js";
import { doctorStatus, lookForKit } from "../doctor-status.js";
import { EXIT } from "../runtime.js";
import { hostPresence } from "./setup-hosts.js";
/** The step a person takes after every install, whatever the AI CLI: a terminal opened before keeps the old PATH. */
const NEW_TERMINAL = `open a new terminal: one opened before this install keeps the PATH it had, without ${KIT_NAME}`;
/**
 * `teamrig install`'s last step, the hand-off: what the install could not do for its person. A writing run first
 * names each problem the install's own checks find (doctor's, each with its fix), then, numbered once in the order
 * to take them, each AI CLI's steps by hand (sign in, trust hooks or folders), the reload of a session opened before
 * the install, a new terminal, and each one-time step the team's config waits on. A preview names the by-hand steps
 * only, as the checks read what the install writes. It reads only and never fails the install.
 */
export async function handOffStep(runtime, hosts, write) {
    runtime.out.stdout('STEP hand-off');
    const look = await lookForKit(runtime);
    const checks = write ? await checkLines(runtime, look) : [`PREVIEW the install's own checks run once it has written, each problem named with its fix`];
    const steps = [...(await byHandSteps(runtime, hosts)), NEW_TERMINAL, ...pendingOf(look)];
    [...checks, `BY HAND, in this order:`, ...steps.map((step, index) => `  ${index + 1}. ${step}`)].forEach((line) => runtime.out.stdout(`  ${line}`));
    return EXIT.ok;
}
/** Each problem doctor's report finds, with its fix; one line when there is none. */
async function checkLines(runtime, look) {
    const problems = statusProblems(await doctorStatus(runtime, look), KIT_NAME);
    if (problems.length === 0) {
        return [`OK every install check passes (${KIT_NAME} doctor shows each)`];
    }
    return problems.map((problem) => `MISSING ${problem.detail}; fix: ${problem.fix}`);
}
/** Each AI CLI on this machine's steps by hand, then the reload of a session it opened before the install. */
async function byHandSteps(runtime, hosts) {
    const lines = [];
    for (const shipped of hosts) {
        const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
        const { steps } = ports;
        if (isUnsupported(steps) || (await hostPresence(runtime, ports)).kind === 'absent') {
            continue;
        }
        const own = steps.byHand?.(KIT_NAME) ?? [];
        lines.push(...own.map((step) => `${shipped.name}: ${step}`), `${shipped.name}: in a session opened before this install, type ${steps.reloadPlugins}`);
    }
    return lines;
}
/** The one-time steps the team's config waits on, each with what its person types; none where there is no team. */
function pendingOf(look) {
    if (look.kind === 'none') {
        return [];
    }
    return pendingSteps({ config: look.kit.load }).map((step) => `${step.title}: type ${step.command}`);
}
