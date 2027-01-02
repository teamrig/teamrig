import { formatRunRecord, RUN_RECORD_FORMAT, RUN_RECORD_QUIET_FORMAT, runRecordPathOf } from "../../delivery/detached-runs.js";
import { AdoptedError, claimPathOf, claimsDirOf } from "../../delivery/claims.js";
import { DETACHED_RUN_ID } from "../../delivery/ledger.js";
import { PARKED_AFTER_FORMAT, PARKED_FORMAT, PARKED_QUIET_FORMAT, parkedAfter, parkedDirOf } from "../../delivery/parked.js";
import { keepRunEnd, passed, RUN_END_FORMAT, RUN_END_QUIET_FORMAT } from "../../delivery/run-ends.js";
import { detachedDirOf, detachedLogOf } from "../../delivery/places.js";
import { parkedEnvOf } from "../../core/child-env.js";
import { errorMessage } from "../../core/guards.js";
import { SecretScanner } from "../../core/secrets.js";
import { postLine } from "../../inbox/inbox.js";
import { UsageError } from "../args.js";
import { childEnvOf } from "../host.js";
import { EXIT, RefusedError, WithdrawnError } from "../runtime.js";
import { postUrgentLine } from "../urgent-line.js";
import { inboxDepsOf } from "../inbox-deps.js";
import { parkStep } from "./queue-dispatch.js";
export const UNREPORTED = { started: async () => undefined, opened: async () => undefined, ended: async () => undefined, withdrawn: async () => undefined, notRun: async () => undefined, holdsStep: async () => true };
/** Ends a run whose step a newer dispatcher adopted (`AdoptedError`), before it starts the step or records a refusal. */
export async function refuseAdopted(reporting) {
    if (!(await reporting.holdsStep())) {
        throw new AdoptedError();
    }
}
/** Tells `reporting` of a step that ended on `error`, with no last line of its own: refused, withdrawn or broken. */
export async function reportError(reporting, error) {
    if (error instanceof WithdrawnError) {
        await reporting.withdrawn(`REFUSED ${error.message}`);
        return;
    }
    await reporting.ended(error instanceof RefusedError ? `REFUSED ${error.message}` : `FAILED ${errorMessage(error)}`);
}
/** The last line of a run that never ran its step, as its end record holds it, so a step queued after it drops too. */
export const NOT_RUN_LAST = 'NOT RUN';
/** Writes the detached run's record; a record that cannot be written is said in the log, never failing the step. */
async function keepRunRecord(runtime, say, path, record) {
    try {
        await runtime.files.write(path, formatRunRecord(record));
    }
    catch (error) {
        say(`its run record was not written, so a death of this run goes untold: ${errorMessage(error)}`);
    }
}
/** Posts `text` from `session` to its own inbox with no wake; why it was not posted, or undefined once it is. */
export async function postUnwoken(runtime, kit, config, session, text) {
    try {
        return await postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), { to: session, from: session, text, now: new Date(runtime.clock.now()) });
    }
    catch (error) {
        return errorMessage(error);
    }
}
/**
 * A detached run's session hears in its inbox when its step starts, and, with a wake, when it ends or is refused, since
 * no shell waits for its last line; a line that cannot be posted is said in the log, never failing the step. The run
 * keeps its record (detached-runs.ts) from now until its end line, so a sweep tells its session if it dies before
 * then, and with its step's start record once that is in the ledger, so the sweep closes it too (T2942). It logs its
 * pid, so a death can be traced to what ended it, as the shared dispatcher's, with the command that drops this step
 * alone: a session that took the pid for its step's own stopped every session's steps (T7088). As it ends it keeps its
 * end record (run-ends.ts) before its run record goes, so a step queued after it (`queue --after-run`, T7656) never
 * finds neither; when that step runs next on a pass, its end line wakes no one: the chain's last step does. When that
 * next step is quiet, and so will wake no one, the end line wakes the session after all. A quiet run's session hears
 * only of an end that is no pass, in one line that wakes no one; its records say it is quiet, for a sweep and for a
 * step queued after it. Nor does the end line of a step `teamrig withdraw` took out (T7861) wake anyone: its session
 * did that and read it there, or `withdraw` woke it. A loud one with a step queued after it still wakes, as `withdraw`
 * does not name that step.
 */
export async function detachedReporting(runtime, kit, config, say, run) {
    const { command, id, session, what, log, dir, claimed, arrivedAt, quiet = false } = run;
    const recordPath = runRecordPathOf(dir, id);
    /**
     * Removing its dispatcher's claim is how it keeps its step: of it and an adopter, which removes the same claim, only
     * one removes the file. A removal that throws is said and counts as held: a step left unrun with no end line is worse
     * than the rare step run twice.
     */
    const holding = async () => {
        if (!claimed) {
            return true;
        }
        try {
            return await runtime.files.remove(claimPathOf(claimsDirOf(dir), id, runtime.pid));
        }
        catch (error) {
            say(`its claim was not removed, so it runs its step as its own: ${errorMessage(error)}`);
            return true;
        }
    };
    let held;
    const holdsStep = () => {
        held ??= holding();
        return held;
    };
    // The first arrival, never an adoption's own time: the next adopter reads the step's place in line from this record,
    // so a step adopted again would else move back to when it was last adopted (T7971).
    const startedAt = new Date(arrivedAt ?? runtime.clock.now()).toISOString();
    const loud = { v: RUN_RECORD_FORMAT, command, id, team: kit.paths.team, session, what, log, pid: runtime.pid, startedAt };
    const record = quiet ? { ...loud, v: RUN_RECORD_QUIET_FORMAT, quiet } : loud;
    say(`detached run ${id}: runs inside the queue dispatcher (pid ${runtime.pid}), which every session's steps share: do not stop that process; to drop this step while it waits: teamrig withdraw --session ${session} --what ${id}`);
    await keepRunRecord(runtime, say, recordPath, record);
    let running = record;
    /** Posts `text` to the session's inbox with no wake; a line not posted is said in the log as its `kind` line. */
    const tell = async (kind, text) => {
        const problem = await postUnwoken(runtime, kit, config, session, text);
        if (problem !== undefined) {
            say(`its ${kind} line was not posted to ${session}'s inbox: ${problem}`);
        }
    };
    /** Posts `text`, the run's end line, waking the session. */
    const wake = async (text) => {
        const problem = await postUrgentLine(runtime, kit, config, { to: session, from: session, text });
        if (problem !== undefined) {
            say(`its end line was not posted to ${session}'s inbox: ${problem}`);
        }
    };
    /** Keeps the end record, then removes the run record: a step queued after this run waits while either is there. */
    const close = async (last) => {
        try {
            const end = { v: RUN_END_FORMAT, id, session, last, endedAt: new Date(runtime.clock.now()).toISOString() };
            await keepRunEnd(runtime.files, dir, quiet ? { ...end, v: RUN_END_QUIET_FORMAT, quiet } : end);
        }
        catch (error) {
            say(`its end record was not written, so a step queued after it does not run: ${errorMessage(error)}`);
        }
        // Removed before the line: of this run and a sweep, only the one whose removal takes the record reports a death.
        try {
            await runtime.files.remove(recordPath);
        }
        catch (error) {
            say(`its run record was not removed: ${errorMessage(error)}`);
        }
    };
    /** The step parked to run after this one, if any; one not found leaves the end line waking, as it did before. */
    const next = async () => {
        try {
            return await parkedAfter(runtime.files, parkedDirOf(dir), id);
        }
        catch (error) {
            say(`the step queued after it was not looked for: ${errorMessage(error)}`);
            return undefined;
        }
    };
    /** Ends a run that did not pass, naming the step queued after it, which will not run: with a wake, unless it is quiet. */
    const endUnpassed = async (ended, after) => {
        const dropped = after === undefined ? '' : `; ${after.id}, queued after it, will not run`;
        const text = `${ended}${dropped}; log ${log}`;
        await (quiet ? tell('end', text) : wake(text));
    };
    return {
        started: async () => {
            running = { ...record, runningAt: new Date(runtime.clock.now()).toISOString() };
            await keepRunRecord(runtime, say, recordPath, running);
            if (!quiet) {
                await tell('start', `${command} ${id} started: ${what}; log ${log}`);
            }
        },
        opened: async (step) => {
            await keepRunRecord(runtime, say, recordPath, { ...running, step });
        },
        ended: async (last) => {
            if (!(await holdsStep())) {
                // Adopted: its adopter runs the step under this id and keeps its record, end and line.
                return;
            }
            await close(last);
            if (quiet && passed({ last })) {
                return;
            }
            const after = await next();
            const ended = `${command} ${id} ended: ${what}: ${last}`;
            if (after !== undefined && passed({ last })) {
                // The chain goes on: the step after it ends with its own line, which wakes the session if it is the last. A
                // quiet one never does, so before it this pass wakes instead.
                const going = `${ended}; next: ${after.id} runs now; log ${log}`;
                await (after.quiet === true ? wake(going) : tell('end', going));
                return;
            }
            await endUnpassed(ended, after);
        },
        withdrawn: async (last) => {
            if (!(await holdsStep())) {
                return;
            }
            await close(last);
            const after = await next();
            const ended = `${command} ${id} ended: ${what}: ${last}`;
            if (after === undefined) {
                await tell('end', `${ended}; log ${log}`);
                return;
            }
            await endUnpassed(ended, after);
        },
        notRun: async ({ reason, unwoken }) => {
            if (!(await holdsStep())) {
                return;
            }
            await close(`${NOT_RUN_LAST}: ${reason}`);
            const text = `${command} ${id} not run: ${what}: ${reason}; log ${log}`;
            // The run it followed woke the session when it did not pass, naming this step, unless that run was quiet: then
            // nobody was woken for a step asked for loudly, so its own line wakes. The same holds for a run that died: a sweep
            // tells a loud one's death with a wake, a quiet one's without.
            await (unwoken && !quiet ? wake(text) : tell('end', text));
        },
        holdsStep,
    };
}
/**
 * `lock`, telling `reporting` the run started the first time it takes the lock: a command that waits in the lock's line
 * inside its own flow (`teamrig merge`) starts when it gets its turn, as a queued step does. A run whose step a newer
 * dispatcher adopted meanwhile (T7748) lets that turn go and ends (`AdoptedError`): its adopter merges.
 */
export function startedOnTurn(lock, reporting) {
    let told = false;
    return {
        acquire: async (...asked) => {
            const taking = await lock.acquire(...asked);
            if (taking.kind === 'taken' && !told) {
                if (!(await reporting.holdsStep())) {
                    await lock.release(taking.lock);
                    throw new AdoptedError();
                }
                told = true;
                await reporting.started();
            }
            return taking;
        },
        release: (held) => lock.release(held),
    };
}
/** A detached run has no shell to watch: `--detach`'s returned at once, so nothing stops it but its time limit. */
export function unwatched() {
    return { starters: [], stop: new AbortController().signal, ended: () => undefined, tabAlive: () => false, close: () => undefined };
}
/** The id `--detach` gives its run: the UTC second it started and the caller's process id, so two starts differ. */
export function detachedIdOf(now, pid) {
    const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    return `${stamp}-${pid}`;
}
/** `--detached-run`: the id of the run `--detach` started; set only by it. */
export function detachedRunIdOf(args) {
    const id = args.flags.get('detached-run');
    if (id !== undefined && !DETACHED_RUN_ID.test(id)) {
        throw new UsageError('--detached-run is set by --detach: run the step with --detach');
    }
    return id;
}
/** `--claimed`: its dispatcher holds a claim on its step (T7748); set only by the dispatcher, on a detached run. */
export function claimedOf(args) {
    if (!args.switches.has('claimed')) {
        return false;
    }
    if (!args.flags.has('detached-run')) {
        throw new UsageError('--claimed is set by the dispatcher on a detached run: never give it by hand');
    }
    return true;
}
/**
 * `--arrived-at`: the epoch ms a waiting step first joined the host lock's line, so the detached run that takes it on
 * keeps that place instead of going to the end: set by queue's hand-over of a step whose shell ended and by the
 * dispatcher on a step it adopts (T7748), only with `--detached-run`, and never past now.
 */
export function arrivedAtOf(args, now) {
    const text = args.flags.get('arrived-at');
    if (text === undefined) {
        return undefined;
    }
    if (!args.flags.has('detached-run')) {
        throw new UsageError('--arrived-at is set by teamrig on a detached run, to keep a waiting step its place in line: never give it by hand');
    }
    const at = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(at) || at <= 0 || at > now) {
        throw new UsageError(`--arrived-at takes the epoch milliseconds the step joined the line, at most now: ${text}`);
    }
    return at;
}
/** The detached places of run `id` of the team `kit`. */
export function detachedPlacesOf(kit, config, id) {
    return { team: kit.paths.team, dir: detachedDirOf(config.delivery, kit.paths), log: detachedLogOf(config.delivery, kit.paths, id) };
}
/**
 * Parks this run for the host's dispatcher (`queue --dispatch`, T4093), which runs its `argv` as a detached run that
 * outlives this command and its shell, its output and its lines in its log, then prints QUEUED: a step longer than a
 * Bash tool's wait no longer holds one open, nor dies with the shell Claude Code's reaper ends, and while it waits for
 * its turn it holds a file, not a node process. Only allow-listed variables go on disk (`parkedEnvOf`), so no secret
 * does: the rest, credentials too, the run gets from the dispatcher's environment. A quiet run prints nothing.
 */
export async function startDetached(runtime, places, run) {
    const { id, session, what, argv, after, quiet = false } = run;
    const step = {
        v: PARKED_FORMAT,
        id,
        team: places.team,
        session,
        what,
        log: places.log,
        argv: [...argv],
        cwd: runtime.cwd,
        env: parkedEnvOf(runtime.env, childEnvOf(runtime).parked),
        parkedAt: new Date(runtime.clock.now()).toISOString(),
    };
    const following = after === undefined ? step : { ...step, v: PARKED_AFTER_FORMAT, after };
    await parkStep(runtime, places.dir, quiet ? { ...following, v: PARKED_QUIET_FORMAT, quiet } : following);
    if (quiet) {
        return EXIT.ok;
    }
    const when = after === undefined ? '' : ` once ${after} passes`;
    runtime.out.stdout(`QUEUED ${id}: ${what} runs detached${when}; log ${places.log}; ${session}'s inbox gets a line when it starts and when it ends`);
    return EXIT.ok;
}
