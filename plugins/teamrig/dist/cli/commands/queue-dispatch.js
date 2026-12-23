import { join } from 'node:path';
import { OLDER_OFF_SWITCHES } from "../../composition/connector-switches.js";
import { dispatchedEnvOf } from "../../core/child-env.js";
import { errorMessage, isRecord, numberField, stringField } from "../../core/guards.js";
import { compareVersions, parseVersion } from "../../core/release-version.js";
import { KIT_VERSION } from "../../core/version.js";
import { DETACHED_COMMANDS, isDetachedCommand, parseRunRecord, RUN_RECORD_SUFFIX, runRecordPathOf } from "../../delivery/detached-runs.js";
import { claimParked, hasParked, park, parkedDirOf, parkedPathOf, parseParked } from "../../delivery/parked.js";
import { readRunEnd } from "../../delivery/run-ends.js";
import { parseArgs, UsageError } from "../args.js";
import { childEnvOf } from "../host.js";
import { EXIT, RefusedError } from "../runtime.js";
/** The dispatcher's record in the detached folder: its pid, written only by the dispatcher that holds the folder. */
export const DISPATCHER_RECORD = 'dispatcher.json';
/**
 * The record of a dispatcher of another teamrig waiting to take the folder over (T4642), in the detached folder: the
 * holder reads it, stops taking parked steps and gives up the folder, so a teamrig installed since runs them.
 */
export const DISPATCHER_NEXT = 'dispatcher.next.json';
/** The dispatcher's own log in the detached folder; each step's lines go to that step's log. */
export const DISPATCHER_LOG = 'dispatcher.log';
/** How often the dispatcher looks for newly parked steps: a parked step joins the host lock's line within this. */
export const DISPATCH_POLL_MS = 2_000;
/** The switch that runs `queue` as the dispatcher, the words a dispatcher's command line holds. */
export const DISPATCH_SWITCH = 'dispatch';
const DISPATCH_WORDS = `queue --${DISPATCH_SWITCH}`;
/** How often the dispatcher samples the host lock's line while it runs (T4266): once a minute. */
export const LINE_SAMPLE_EVERY_MS = 60_000;
/**
 * A sampler that runs `sample` at most once every {@link LINE_SAMPLE_EVERY_MS}, and tells only its first failure in
 * the dispatcher's log: a sample is evidence for a later read, so a failed one never stops a step.
 */
function pacedSampler(runtime, sample) {
    let last;
    let told = false;
    return async () => {
        const now = runtime.clock.now();
        if (last !== undefined && now - last < LINE_SAMPLE_EVERY_MS) {
            return;
        }
        last = now;
        try {
            await sample();
        }
        catch (error) {
            if (!told) {
                told = true;
                runtime.out.stdout(`line sample failed, told once: ${errorMessage(error)}`);
            }
        }
    };
}
function parseDispatcher(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    if (!isRecord(value)) {
        return undefined;
    }
    const [pid, startedAt, script, version] = [numberField(value, 'pid'), stringField(value, 'startedAt'), stringField(value, 'script'), stringField(value, 'version')];
    if (pid === undefined || startedAt === undefined || !Number.isSafeInteger(pid)) {
        return undefined;
    }
    return { pid, startedAt, ...(script === undefined ? {} : { script }), ...(version === undefined ? {} : { version }) };
}
/** The record of the dispatcher this process runs as: its pid, its start, its script, its release. */
function ownRecord(runtime) {
    return `${JSON.stringify({ pid: runtime.pid, startedAt: new Date(runtime.clock.now()).toISOString(), script: runtime.self.script, version: KIT_VERSION })}\n`;
}
/**
 * Whether the dispatcher a record names still runs: its process is alive and, when the system shows its command
 * line, that line is a dispatcher's, so a later process that took a dead dispatcher's pid is not taken for it.
 */
async function dispatcherRuns(runtime, record) {
    if (!runtime.sessionProcesses.alive(record.pid)) {
        return false;
    }
    const info = await runtime.sessionProcesses.describe(record.pid);
    return info === undefined || info.commandLine === '' || info.commandLine.includes(DISPATCH_WORDS);
}
/** The live dispatcher the record `name` in the detached folder `dir` names, or undefined: a torn or missing record is none. */
async function liveRecord(runtime, dir, name) {
    const text = await runtime.files.read(join(dir, name));
    const record = text === undefined ? undefined : parseDispatcher(text);
    return record !== undefined && (await dispatcherRuns(runtime, record)) ? record : undefined;
}
/** The live dispatcher holding the detached folder `dir`, or undefined. */
async function liveDispatcher(runtime, dir) {
    return await liveRecord(runtime, dir, DISPATCHER_RECORD);
}
/** A teamrig dispatcher's command line: a teamrig entry script (`dist/cli/main.js`) run as `queue --dispatch` and nothing more. */
const DISPATCHER_LINE = /[\\/]dist[\\/]cli[\\/]main\.js"?\s+queue\s+--dispatch\s*$/;
/** Whether `commandLine` is a teamrig dispatcher's: an empty line, which the system shows for another user's process, is not. */
export function isDispatcherLine(commandLine) {
    return DISPATCHER_LINE.test(commandLine.trim());
}
/** Whether the dispatcher `pid` runs a step of the detached folder `dir`: a run record there names it, waiting for its turn or running. */
async function runsAStep(runtime, dir, pid) {
    for (const name of await runtime.files.list(dir)) {
        if (!name.endsWith(RUN_RECORD_SUFFIX)) {
            continue;
        }
        const text = await runtime.files.read(join(dir, name));
        if (text !== undefined && parseRunRecord(text)?.pid === pid) {
            return true;
        }
    }
    return false;
}
/**
 * Stops the dispatcher the record `name` of the detached folder `dir` names when it is of an older teamrig and runs no
 * step (T7740). A dispatcher installed before T7740 never retires and hands the folder back and forth with another
 * one, so the newer one ends it: on its start, at each wait for the folder and at each poll while it holds the folder,
 * so one an old tab starts later is ended at the next poll. Only a process this folder's own record names counts,
 * as every team's dispatcher runs the same command line, and only when the system shows it as a teamrig dispatcher's.
 * One still running a step is left to end it: ending it would end its step too; it gives the folder up and ends on
 * its own, or, when it takes the folder again, is ended at the next poll once its steps ended. A stop that fails is
 * tried again at each poll, and told once per pid (`failed`), so the dispatcher's log does not fill with it.
 */
async function retireOlder(runtime, dir, name, failed) {
    const text = await runtime.files.read(join(dir, name));
    const record = text === undefined ? undefined : parseDispatcher(text);
    if (record === undefined || record.pid === runtime.pid || !ofOlderTeamrig(runtime, record) || !runtime.sessionProcesses.alive(record.pid)) {
        return;
    }
    const info = await runtime.sessionProcesses.describe(record.pid);
    if (info === undefined || !isDispatcherLine(info.commandLine) || (await runsAStep(runtime, dir, record.pid))) {
        return;
    }
    const ended = await runtime.sessionProcesses.end(record.pid, 'force');
    if (ended.kind !== 'failed') {
        runtime.out.stdout(`stopped dispatcher pid ${record.pid} of ${record.script ?? ''}: an older teamrig, running no step`);
    }
    else if (!failed.has(record.pid)) {
        failed.add(record.pid);
        runtime.out.stdout(`could not stop dispatcher pid ${record.pid} of ${record.script ?? ''}, an older teamrig: ${ended.error}`);
    }
}
/**
 * Stops the folder's holder and its waiting taker where either is an older teamrig's dispatcher running no step
 * (`retireOlder`); `failed` holds the pids whose stop failed and was told.
 */
async function retireOlderDispatchers(runtime, dir, failed) {
    await retireOlder(runtime, dir, DISPATCHER_RECORD, failed);
    await retireOlder(runtime, dir, DISPATCHER_NEXT, failed);
}
/**
 * How the release `record` names stands to this process's (T7740): negative when older, zero when the same, positive
 * when newer; undefined when the record names no release.
 */
function releaseOrder(record) {
    const [theirs, own] = [record.version === undefined ? undefined : parseVersion(record.version), parseVersion(KIT_VERSION)];
    return theirs === undefined || own === undefined ? undefined : compareVersions(theirs, own);
}
/**
 * Whether `record` names a dispatcher of an older teamrig than this process's, which this one takes the folder over
 * from (T4642): an older release, or one from before T7740 that names no release but another script. One release
 * under two install paths is no older teamrig, and nor is a newer one, so the folder never goes back and forth
 * between two teamrigs in use at once (T7740). A record naming no script, from before T4642, is never older.
 */
function ofOlderTeamrig(runtime, record) {
    if (record.script === undefined) {
        return false;
    }
    const order = releaseOrder(record);
    return order === undefined ? record.version === undefined && record.script !== runtime.self.script : order < 0;
}
/** Whether `record` names a dispatcher of a newer teamrig release than this process's (T7740), which this one hands the folder to. */
function ofNewerTeamrig(record) {
    const order = releaseOrder(record);
    return order !== undefined && order > 0;
}
/**
 * Whether a dispatcher of this process's teamrig or a newer one runs, or waits for the folder: a parker then starts
 * none, while a dispatcher of an older teamrig, such as the one installed before an upgrade, gets one of this teamrig
 * to take over (T4642), so a step runs on the newest teamrig that parked one.
 */
async function dispatcherServes(runtime, dir) {
    const holder = await liveDispatcher(runtime, dir);
    if (holder === undefined) {
        return false;
    }
    if (!ofOlderTeamrig(runtime, holder)) {
        return true;
    }
    const waiting = await liveRecord(runtime, dir, DISPATCHER_NEXT);
    return waiting !== undefined && !ofOlderTeamrig(runtime, waiting);
}
/**
 * Starts the dispatcher of the detached folder `dir` unless one of this teamrig or a newer one runs or waits for the folder, hidden
 * and outliving this command. It gets this command's whole environment in memory, never on disk: the credentials
 * `delivery.passEnv` lets a step have come from it. Two parkers that both start one are settled by the dispatcher's
 * record (`holdFolder`): one runs on.
 */
export async function ensureDispatcher(runtime, dir) {
    if (await dispatcherServes(runtime, dir)) {
        return undefined;
    }
    const started = await runtime.processes.startHidden({
        command: runtime.self.node,
        args: [runtime.self.script, 'queue', `--${DISPATCH_SWITCH}`],
        cwd: runtime.cwd,
        env: runtime.env,
        log: join(dir, DISPATCHER_LOG),
    });
    if (started.kind === 'started') {
        return undefined;
    }
    return started.kind === 'missing' ? `${runtime.self.node} was not found` : started.error;
}
/**
 * Parks `step` and makes sure a dispatcher will run it (T4093), so its wait for its turn holds a file, not a process.
 * Parking comes first and the look for a dispatcher after, while a dispatcher about to end gives up its record before
 * its last look for parked steps: one of the two always sees the other, so no step is parked with no dispatcher.
 * When none can start, the step is taken back and the reason thrown, so nothing is left that no one runs.
 */
export async function parkStep(runtime, dir, step) {
    const path = await park(runtime.files, parkedDirOf(dir), step);
    const problem = await ensureDispatcher(runtime, dir);
    if (problem !== undefined) {
        await runtime.files.remove(path);
        throw new RefusedError(`${step.what} did not start detached: ${problem}`);
    }
}
/** Takes the detached folder for this dispatcher: true when its record is now this process's. */
async function holdFolder(runtime, dir) {
    const path = join(dir, DISPATCHER_RECORD);
    const record = ownRecord(runtime);
    if (await runtime.files.createExclusive(path, record)) {
        return true;
    }
    if ((await liveDispatcher(runtime, dir)) !== undefined) {
        return false;
    }
    // A dead dispatcher's record: of two that find it, only the one whose removal takes it may write its own.
    return (await runtime.files.remove(path)) && (await runtime.files.createExclusive(path, record));
}
/** An output that appends each line to `log`, in order; `flushed` waits for the lines written so far. */
function logOutput(runtime, log) {
    let tail = Promise.resolve();
    const write = (line) => {
        tail = tail.then(() => runtime.files.append(log, `${line}\n`)).catch(() => undefined);
    };
    return { stdout: write, stderr: write, flushed: () => tail };
}
/**
 * The runtime a parked step runs in: its own folder, the dispatcher's environment under its own parked variables
 * (`dispatchedEnvOf`), its lines and its command's output in its log.
 */
function stepRuntimeOf(runtime, step, out) {
    const host = childEnvOf(runtime);
    return {
        ...runtime,
        cwd: step.cwd,
        env: dispatchedEnvOf(runtime.env, step.env, host.session, host.parked, OLDER_OFF_SWITCHES),
        out,
        steps: { run: (request) => runtime.steps.run({ ...request, log: request.log ?? step.log }) },
    };
}
/**
 * Runs one parked step as its detached run would, every end of it in its log, never failing the dispatcher. Its
 * arguments are read with its own command's flags and refused unless they are a detached run of a command in
 * `runners`, as a parked step is a file anyone can write.
 */
async function runParked(runtime, step, runners) {
    const out = logOutput(runtime, step.log);
    try {
        const [command, ...rest] = step.argv;
        if (!isDetachedCommand(command)) {
            throw new UsageError(`a parked step runs only a detached ${DETACHED_COMMANDS.join(' or ')} run: ${step.argv.join(' ')}`);
        }
        const runner = runners[command];
        const args = parseArgs([command, ...rest], { [command]: runner.flags }, { [command]: runner.switches }, {}, new Set(['queue']));
        if (!args.flags.has('detached-run')) {
            throw new UsageError(`a parked step runs only a detached ${DETACHED_COMMANDS.join(' or ')} run: ${step.argv.join(' ')}`);
        }
        await runner.run(args, stepRuntimeOf(runtime, step, out));
    }
    catch (error) {
        out.stdout(error instanceof RefusedError ? `REFUSED ${error.message}` : `FAILED ${errorMessage(error)}`);
    }
    await out.flushed();
}
/**
 * For a dispatcher that found the folder held by a live dispatcher of an older teamrig (T4642): records itself as the
 * one waiting to take over and polls until the holder gives the folder up or ends. True once this process holds the
 * folder; false when the holder is of this teamrig or a newer one, or one of those waits already or in its place.
 * `failed` holds the pids of older dispatchers whose stop failed and was told (`retireOlder`).
 */
async function awaitHandOver(runtime, dir, failed) {
    const holder = await liveDispatcher(runtime, dir);
    if (holder === undefined) {
        return await holdFolder(runtime, dir);
    }
    const waiting = await liveRecord(runtime, dir, DISPATCHER_NEXT);
    if (!ofOlderTeamrig(runtime, holder) || (waiting !== undefined && !ofOlderTeamrig(runtime, waiting))) {
        return false;
    }
    await runtime.files.write(join(dir, DISPATCHER_NEXT), ownRecord(runtime));
    runtime.out.stdout(`dispatcher pid ${runtime.pid} waits for dispatcher pid ${holder.pid} of ${holder.script ?? ''} to hand ${dir} over`);
    for (;;) {
        await runtime.sleep(DISPATCH_POLL_MS);
        await retireOlderDispatchers(runtime, dir, failed);
        if (await holdFolder(runtime, dir)) {
            return true;
        }
        const [now, next] = [await liveDispatcher(runtime, dir), await liveRecord(runtime, dir, DISPATCHER_NEXT)];
        if ((now !== undefined && !ofOlderTeamrig(runtime, now)) || (next !== undefined && next.pid !== runtime.pid)) {
            return false;
        }
    }
}
/** The live dispatcher of a newer teamrig waiting to take the folder `dir` over, or undefined. */
async function takerOf(runtime, dir) {
    const waiting = await liveRecord(runtime, dir, DISPATCHER_NEXT);
    return waiting !== undefined && ofNewerTeamrig(waiting) ? waiting : undefined;
}
/**
 * Whether the folder `dir`, given up by this dispatcher, is still free with a live taker polling for it (T7740): this
 * one then leaves it free, as taking it back would beat the taker to it at every poll and hand it over again.
 */
async function takerStillComing(runtime, dir) {
    return (await liveDispatcher(runtime, dir)) === undefined && (await takerOf(runtime, dir)) !== undefined;
}
/** Removes the waiting record once this process took the folder, unless a later dispatcher wrote its own there. */
async function dropOwnWait(runtime, dir) {
    const path = join(dir, DISPATCHER_NEXT);
    const text = await runtime.files.read(path);
    if (text !== undefined && parseDispatcher(text)?.pid === runtime.pid) {
        await runtime.files.remove(path);
    }
}
/**
 * `queue --dispatch`: the host's one dispatcher for the detached folder `dir` (T4093). It takes each parked step and
 * runs it in this process, at once and side by side, so every step waits for its turn here and none holds a node
 * process of its own; a step's tickets and run record carry this pid, so they live and die with the dispatcher, and
 * a sweep tells a dead dispatcher's steps as died (detached-sweep.ts). It ends once nothing is parked or running.
 * A second dispatcher finds the first's record and ends at once, unless the first runs an older teamrig release
 * (T4642, T7740): then it waits, and the first, seeing it wait, takes no more steps, gives up the folder and ends once
 * its own running steps end, so a teamrig installed while the host stays busy still runs every step parked since. One
 * release under two install paths is one teamrig, and the folder never goes back to an older one, so two teamrigs in
 * use at once never stack dispatchers; a dispatcher that gave the folder up leaves it free while its taker lives,
 * rather than beat the taker to it at every poll (T7740). Given `sample`, it
 * samples the host lock's line once a minute while it holds the folder (T4266).
 */
export async function dispatch(runtime, dir, runners, sample) {
    const failedStops = new Set();
    await retireOlderDispatchers(runtime, dir, failedStops);
    if (!(await holdFolder(runtime, dir)) && !(await awaitHandOver(runtime, dir, failedStops))) {
        runtime.out.stdout(`a dispatcher already runs for ${dir}`);
        return EXIT.ok;
    }
    await dropOwnWait(runtime, dir);
    runtime.out.stdout(`dispatcher pid ${runtime.pid} for ${dir}`);
    const running = new Set();
    const runningIds = new Set();
    const pending = runPendingOf(runtime, dir, runningIds);
    const told = new Set();
    const sampled = sample === undefined ? undefined : pacedSampler(runtime, sample);
    let handedTo;
    for (;;) {
        if (handedTo === undefined) {
            await retireOlderDispatchers(runtime, dir, failedStops);
            handedTo = await takerOf(runtime, dir);
            if (handedTo !== undefined) {
                await runtime.files.remove(join(dir, DISPATCHER_RECORD));
                runtime.out.stdout(`hands ${dir} to dispatcher pid ${handedTo.pid} of ${handedTo.script ?? ''}; ends once its ${running.size} running step(s) end`);
            }
        }
        const claimed = handedTo === undefined ? await claimAndTell(runtime, dir, told, sampled, pending) : { steps: [], held: 0 };
        for (const step of claimed.steps) {
            runtime.out.stdout(`running parked step ${step.id}: ${step.what}`);
            runningIds.add(step.id);
            const done = runParked(runtime, step, runners).finally(() => {
                running.delete(done);
                runningIds.delete(step.id);
            });
            running.add(done);
        }
        // A step held for a run still to end keeps the dispatcher polling: that run is running here or, alive, elsewhere.
        if (claimed.steps.length === 0 && running.size === 0 && claimed.held === 0) {
            // The record goes before the last look: a step parked after that look finds no dispatcher and starts one. A
            // dispatcher that handed the folder over gave its record up already; the one there now is its taker's, and
            // until its taker holds the folder, this one waits for that rather than taking it back.
            if (handedTo === undefined) {
                await runtime.files.remove(join(dir, DISPATCHER_RECORD));
            }
            else if (await takerStillComing(runtime, dir)) {
                await runtime.sleep(DISPATCH_POLL_MS);
                continue;
            }
            if (!(await hasParked(runtime.files, parkedDirOf(dir), told)) || !(await holdFolder(runtime, dir))) {
                runtime.out.stdout(handedTo === undefined ? 'dispatcher ends: nothing parked or running' : 'dispatcher ends: handed the folder over');
                return EXIT.ok;
            }
            // Its taker ended before taking the folder: this dispatcher holds it again and runs on.
            handedTo = undefined;
            continue;
        }
        await runtime.sleep(DISPATCH_POLL_MS);
    }
}
/**
 * Whether the run `id` of the detached folder `dir` is still to end (T7656): it has no end record, and it runs in
 * this dispatcher, waits parked, or has the record of a run whose process lives. A run that died with no end is not
 * pending, so a step queued after it starts and says it was not run, rather than waiting for ever.
 */
function runPendingOf(runtime, dir, runningIds) {
    return async (id) => {
        if ((await readRunEnd(runtime.files, dir, id)) !== undefined) {
            return false;
        }
        if (runningIds.has(id)) {
            return true;
        }
        const parked = await runtime.files.read(parkedPathOf(parkedDirOf(dir), id));
        if (parked !== undefined && parseParked(parked) !== undefined) {
            return true;
        }
        const text = await runtime.files.read(runRecordPathOf(dir, id));
        const record = text === undefined ? undefined : parseRunRecord(text);
        return record !== undefined && runtime.sessionProcesses.alive(record.pid);
    };
}
/** Samples the line when due, then claims every parked step, naming once each file that is no parked step. */
async function claimAndTell(runtime, dir, told, sampled, pending) {
    await sampled?.();
    const claimed = await claimParked(runtime.files, parkedDirOf(dir), pending);
    for (const path of claimed.unreadable.filter((name) => !told.has(name))) {
        told.add(path);
        runtime.out.stdout(`left ${path}: it is no parked step`);
    }
    return claimed;
}
