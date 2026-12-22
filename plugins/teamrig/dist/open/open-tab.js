import { randomBytes } from 'node:crypto';
import { isTerminalId } from "../composition/adapters.js";
import { terminalPortOf } from "../composition/terminal-ports.js";
import { readTerminalDeclarations } from "../composition/loader.js";
import { launchEnvOf } from "../core/child-env.js";
import { autoOrder, besideTerminal, insideVariables, paneLabel, windowClassAmong } from "./terminal-places.js";
/**
 * The built-in terminals' declarations, in table order: their files alone, read with teamrig's own importer, as they
 * ship with it. One that does not load places nothing; its adapter's own load says why when it is asked to open.
 */
async function placedTerminals() {
    const loads = await readTerminalDeclarations();
    return loads.flatMap((load) => (load.kind === 'loaded' ? [load.value] : []));
}
/** The variables a terminal sets in its panes that tells a run it works inside it: a hook run elsewhere carries them (T7567). */
export async function terminalInsideVariables() {
    return insideVariables(await placedTerminals());
}
/** The terminal this run works in that shows a pane beside it, as the terminals declare it (`besideTerminal`); undefined when none does. */
export async function besideOf(env) {
    const found = besideTerminal(await placedTerminals(), env);
    return found === undefined || !isTerminalId(found.id) ? undefined : { terminal: found.id, beside: found.beside };
}
/**
 * An opened tab in words for a log: `windows-terminal opened it`, and that the focus did not come back when the port
 * says so, so the log counts how often the hand-back fails (T6723).
 */
export function openedWords(outcome) {
    return `${outcome.terminal} opened it${focusLostNote(outcome.focusLost)}`;
}
/** What a line about an opened tab adds when the terminal lost the focus to it, one wording for every log to count by (T6723). */
export const FOCUS_LOST_NOTE = '; the focus did not come back to the window the person worked in';
/** `FOCUS_LOST_NOTE` when the focus was lost, else nothing. */
export function focusLostNote(focusLost) {
    return focusLost === true ? FOCUS_LOST_NOTE : '';
}
/** The terminals a choice tries, in order: the one chosen, those `auto` finds by their declarations (`autoOrder`), or none for `print`. */
export async function candidatesOf(choice, deps) {
    switch (choice) {
        case 'auto':
            return autoOrder(await placedTerminals(), deps.env, deps.platform).filter(isTerminalId);
        case 'print':
            return [];
        default:
            return [choice];
    }
}
/**
 * The class of the windows of the first terminal `choice` tries whose declaration names one (`windowClassAmong`), so a
 * tool can find that terminal's window; undefined when none it tries does.
 */
export async function windowClassOf(choice, deps) {
    return windowClassAmong(await placedTerminals(), await candidatesOf(choice, deps));
}
/** The token a new pane's wakes must carry: 32 random bytes, so no other pane's token and no guess allows a wake of it. */
export function mintWakeToken() {
    return randomBytes(32).toString('base64url');
}
/** Opens the tab in the chosen terminal, or the first `auto` finds that opens it; `print` tries none. */
export async function openTab(deps, choice, tab) {
    const reasons = [];
    const terminalDeps = { env: launchEnvOf(deps.env, deps.hostVariables), platform: deps.platform, processes: deps.processes, cwd: deps.cwd };
    for (const terminal of await candidatesOf(choice, deps)) {
        const reach = await terminalPortOf(terminal, terminalDeps, deps.importer);
        if (reach.kind === 'refused') {
            reasons.push(`${terminal}: ${reach.why}`);
            continue;
        }
        const answer = await reach.port.open({ ...tab, identity: {}, wakeToken: mintWakeToken() });
        switch (answer.kind) {
            case 'opened':
                return { kind: 'opened', terminal, label: paneLabel(reach.declaration), pane: answer.pane, ...(answer.focusLost === true ? { focusLost: true } : {}) };
            case 'unserved':
                reasons.push(`${terminal} opens no tab`);
                break;
            case 'failed':
                reasons.push(`${terminal}: ${answer.why}`);
                break;
        }
    }
    return { kind: 'none', reasons: reasons.length === 0 ? ['the terminal setting is print'] : reasons };
}
/** Why no split opened when the run works in no terminal that splits its own pane. */
export const NO_SPLIT = 'this run works in no terminal that splits its own pane';
/**
 * Splits the pane this run works in and runs the tab's command in the new pane (T5105, T5236): only a terminal the run
 * works in whose declaration splits the run's own pane (`besideOf`), whatever `open.terminal` says. The terminal's port
 * serves the split; how it keeps the focus is the port's own.
 */
export async function openSplit(deps, tab) {
    const beside = await besideOf(deps.env);
    if (beside?.beside !== 'split') {
        return { kind: 'none', reasons: [NO_SPLIT] };
    }
    const { terminal } = beside;
    const reach = await terminalPortOf(terminal, { env: launchEnvOf(deps.env, deps.hostVariables), platform: deps.platform, processes: deps.processes, cwd: deps.cwd }, deps.importer);
    if (reach.kind === 'refused') {
        return { kind: 'none', reasons: [`${terminal}: ${reach.why}`] };
    }
    const { title, folder, argv, focus } = tab;
    const answer = await reach.port.split({ title, folder, argv, focus, identity: {}, wakeToken: mintWakeToken() });
    switch (answer.kind) {
        case 'split':
            return { kind: 'opened', terminal };
        case 'unserved':
            return { kind: 'none', reasons: [`${terminal} splits no pane`] };
        case 'failed':
            return { kind: 'none', reasons: [`${terminal}: ${answer.why}`] };
    }
}
