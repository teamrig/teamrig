import { launchOf, terminalOf } from "../../config/launch.js";
import { LeadTree } from "../../config/lead-tree.js";
import { autoRestartOf } from "../../config/refresh.js";
import { errorMessage } from "../../core/guards.js";
import { withoutCredentials } from "../../core/child-env.js";
import { KIT_NAME } from "../../core/home.js";
import { plainLine } from "../../core/printable.js";
import { SecretScanner } from "../../core/secrets.js";
import { postLine } from "../../inbox/inbox.js";
import { focusLostNote } from "../../open/open-tab.js";
import { refreshPrompt } from "../../open/prompt.js";
import { ClearAsks, clearAskDir } from "../../refresh/clear-asks.js";
import { helperCapOf } from "../../refresh/helper-hold.js";
import { personHoldOf, runRestart } from "../../refresh/restart.js";
import { RestartLog } from "../../refresh/restart-log.js";
import { RefreshStore } from "../../refresh/store.js";
import { RestoreRegistry, restoreSessionsDir } from "../../restore/registry.js";
import { WakeAsks } from "../../wake/asks.js";
import { onePositional, requiredFlag, UsageError } from "../args.js";
import { fileRoutesOf, hostProgramsOf, leadLaunchOf, sessionProcessCheckOf, transcriptsOf } from "../host.js";
import { openKit, reloadTeamConfig, requireConfig, rosterOf, teamZone } from "../kit.js";
import { cpuHoldOf } from "../headroom.js";
import { EXIT } from "../runtime.js";
import { inboxDepsOf } from "../inbox-deps.js";
import { hiddenVariablesOf } from "../secret-env.js";
import { refreshNoteLinesOf } from "./hook.js";
import { idFlag, openSessionTab } from "./open.js";
/** What the session must know about its restart, as an inbox line: why none happened, or what failed after it. */
function inboxLineOf(result) {
    switch (result.kind) {
        case 'cancelled':
        case 'cleared':
            return undefined;
        case 'failed':
            return `the automatic restart did not happen: ${result.why}; type /clear for a fresh start`;
        case 'restarted':
            switch (result.endCommand?.kind) {
                case undefined:
                case 'done':
                    return undefined;
                case 'missing':
                    return 'you were restarted, but refresh.endCommand was not found, so the hooks a hard end skips did not run';
                case 'failed':
                    return `you were restarted, but refresh.endCommand failed (${result.endCommand.error}), so the hooks a hard end skips did not run`;
            }
    }
}
/** The restart's result as the line its run prints and logs. */
export function resultLineOf(result, name) {
    switch (result.kind) {
        case 'cancelled':
            return `CANCELLED the restart of ${name}: ${result.why}`;
        case 'failed':
            return `FAILED the restart of ${name}: ${result.why}`;
        case 'cleared':
            return `CLEARED ${name}: its tab ran /clear`;
        case 'restarted':
            return `RESTARTED ${name} in ${result.where === 'same tab' ? 'the same tab' : 'a new tab'}${focusLostNote(result.focusLost)}`;
    }
}
/**
 * Tells the session's leader (the lead of its own refresh) once that live helpers hold the refresh past
 * `refresh.helperHoldMaxMinutes`; why it could not, undefined once told. The helpers' descriptions are the session's
 * words, so when the secret check refuses the line it goes without them.
 */
async function tellHeld(runtime, held, hold) {
    const { kit, config, id, name } = held;
    const to = new LeadTree(config).leaderOf(id) ?? config.roles.lead;
    const since = teamZone(config, runtime).clock(new Date(hold.since));
    const lineOf = (why) => `${name}'s refresh is held since ${since}, past refresh.helperHoldMaxMinutes (${config.refresh.helperHoldMaxMinutes} min): ${plainLine(why)}. Its restart still waits for them: stop them in its tab, or type /clear there, which ends them`;
    const post = (why) => postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), { to, from: KIT_NAME, text: lineOf(why), now: new Date(runtime.clock.now()) });
    const [count = hold.why] = hold.why.split(': ');
    const problem = (await post(hold.why)) === undefined ? undefined : await post(count);
    if (problem !== undefined) {
        runtime.out.stderr(`WARN the inbox line to ${to} was not written: ${problem}`);
    }
    return problem;
}
/**
 * `restart <id> --team <team> --at <time> --project <dir>`: the automatic context refresh's restart,
 * which the Stop hook starts hidden once the session's handover is written (`runRestart`): the tab's mod
 * runs /clear when it claims the ask in time, else the session's process is ended. A new tab,
 * when one is needed, opens in the project folder the way `open`'s does. What the session must know
 * goes to its inbox, which it reads at its next prompt or start; every outcome goes to the restart
 * log (`RestartLog`); exit 1 when no restart happened.
 */
export async function restart(args, runtime) {
    const id = idFlag('session', onePositional(args, 'id'));
    const team = idFlag('--team', requiredFlag(args.flags, 'team'));
    const at = requiredFlag(args.flags, 'at');
    if (Number.isNaN(Date.parse(at))) {
        throw new UsageError(`--at "${at}" is not a time`);
    }
    const project = requiredFlag(args.flags, 'project');
    const kit = await openKit(runtime, team);
    const config = requireConfig(kit, runtime, 'read');
    const roster = await rosterOf(runtime, kit, config);
    const name = roster.nameOf(id) ?? id;
    const store = new RefreshStore(runtime.files, kit.paths);
    const log = new RestartLog(runtime.files, kit.paths);
    if (!config.refresh.enabled || !autoRestartOf(config, id)) {
        await store.clearRestart(id);
        const off = { kind: 'cancelled', why: 'the automatic restart is off (refresh.autoRestart in the team config)' };
        await logRestart(runtime, log, { session: id, at, endedAt: new Date(runtime.clock.now()).toISOString(), result: off });
        runtime.out.stdout(resultLineOf(off, name));
        return EXIT.ok;
    }
    const result = await runRestart({
        store,
        files: runtime.files,
        reader: transcriptsOf(runtime),
        processes: runtime.sessionProcesses,
        clock: runtime.clock,
        sleep: runtime.sleep,
        platform: runtime.platform,
        hostPrograms: hostProgramsOf(runtime),
        asks: new ClearAsks(runtime.files, clearAskDir(kit.paths.kitHome)),
        restore: new RestoreRegistry(runtime.files, restoreSessionsDir(kit.paths.kitHome)),
        isSessionProcess: sessionProcessCheckOf(runtime),
        // The lead decides which sessions run, so its tab never waits for room, as in `open`.
        tabHold: async () => (id === roster.holderOf('lead') ? undefined : cpuHoldOf(runtime, kit.paths, config)),
        openTab: async () => {
            // A restart is never typed by a person: its tab keeps the focus where the owner left it (T2510).
            const tab = { team, id, name, project, prompt: refreshPrompt(team, id, store.handoverPath(id)), terminal: terminalOf(config, id), teamWindow: config.open.teamWindow, focus: 'keep' };
            const { outcome } = await openSessionTab(runtime, tab);
            if (outcome.kind !== 'opened') {
                return outcome;
            }
            return outcome.focusLost === true ? { kind: 'opened', focusLost: true } : { kind: 'opened' };
        },
        launchEffort: async () => {
            // Read afresh: a typed /effort writes its level back to the config while the restart waits.
            const load = await reloadTeamConfig(runtime, kit);
            return load.status === 'loaded' ? launchOf(load.config, id, leadLaunchOf(runtime)).effort : undefined;
        },
        tellLeader: (hold) => tellHeld(runtime, { kit, config, id, name }, hold),
        wake: async (prompt) => {
            // The ask only makes a line wake its receiver: the line is the record, and reaches a team with wakes off at its next prompt.
            const now = runtime.clock.now();
            const secrets = new SecretScanner(config.register.secretPatterns);
            // The refresh is already taken here: a line that cannot be written is said, never thrown, so the run still logs its clear.
            const problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, secrets, { to: id, from: KIT_NAME, text: prompt, now: new Date(now) }).catch(errorMessage);
            if (problem !== undefined) {
                runtime.out.stderr(`WARN the wake line to ${name} was not written: ${problem}`);
                return;
            }
            if (config.wake.enabled) {
                await new WakeAsks(runtime.files, kit.paths.wakeAsks).post(id, { from: KIT_NAME, text: prompt, at: now });
            }
        },
        lateNote: (ready, fresh) => refreshNoteLinesOf(runtime, kit, config, store, id, ready, { start: 'cleared', transcript: fresh }),
    }, {
        team,
        id,
        at,
        delayMs: config.refresh.restartDelaySeconds * 1000,
        endCommand: config.refresh.endCommand,
        endEnv: withoutCredentials(runtime.env, config.delivery.passEnv, await hiddenVariablesOf(runtime, config)),
        fallbackCwd: project,
        hold: personHoldOf(config.refresh),
        helperCap: helperCapOf(config.refresh),
        refresh: config.refresh,
        readBeforeEdit: fileRoutesOf(runtime)?.readBeforeEdit,
    });
    const line = inboxLineOf(result);
    if (line !== undefined) {
        const secrets = new SecretScanner(config.register.secretPatterns);
        const problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, secrets, { to: id, from: KIT_NAME, text: line, now: new Date(runtime.clock.now()) });
        if (problem !== undefined) {
            runtime.out.stderr(`WARN the inbox line to ${name} was not written: ${problem}`);
        }
    }
    await logRestart(runtime, log, { session: id, at, endedAt: new Date(runtime.clock.now()).toISOString(), result });
    runtime.out.stdout(resultLineOf(result, name));
    return result.kind === 'failed' ? EXIT.failed : EXIT.ok;
}
/** A log it cannot write is said, but is no reason to fail a restart that already happened. */
async function logRestart(runtime, log, entry) {
    try {
        await log.record(entry);
    }
    catch (error) {
        runtime.out.stderr(`WARN the restart log was not written: ${errorMessage(error)}`);
    }
}
