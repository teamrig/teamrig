import { join } from 'node:path';
import { OLDER_OFF_SWITCHES } from '../../composition/connector-switches.ts';
import { dispatchedEnvOf } from '../../core/child-env.ts';
import { errorMessage, isRecord, numberField, stringField } from '../../core/guards.ts';
import { DETACHED_COMMANDS, isDetachedCommand, parseRunRecord, runRecordPathOf, type DetachedCommand } from '../../delivery/detached-runs.ts';
import { claimParked, hasParked, park, parkedDirOf, parkedPathOf, parseParked, type ParkedStep, type RunPending } from '../../delivery/parked.ts';
import { readRunEnd } from '../../delivery/run-ends.ts';
import { parseArgs, UsageError, type ParsedArgs } from '../args.ts';
import { childEnvOf } from '../host.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode, type Output } from '../runtime.ts';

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

/** How a parked step runs: its command itself, given in by the queue command so this module never imports it. */
export type StepRun = (args: ParsedArgs, runtime: CliRuntime) => Promise<ExitCode>;

/** How a parked run of one command runs: that command's flags and switches, read as the CLI reads them, and the command. */
export interface DetachedRunner {
  readonly flags: readonly string[];
  readonly switches: readonly string[];
  readonly run: StepRun;
}

/** The runner of each command a parked step may run. */
export type DetachedRunners = Readonly<Record<DetachedCommand, DetachedRunner>>;

/** Takes one sample of the host lock's line and stores it (`LineSamples.add`), given in by the queue command. */
export type LineSampler = () => Promise<void>;

/**
 * A sampler that runs `sample` at most once every {@link LINE_SAMPLE_EVERY_MS}, and tells only its first failure in
 * the dispatcher's log: a sample is evidence for a later read, so a failed one never stops a step.
 */
function pacedSampler(runtime: CliRuntime, sample: LineSampler): () => Promise<void> {
  let last: number | undefined;
  let told = false;
  return async () => {
    const now = runtime.clock.now();
    if (last !== undefined && now - last < LINE_SAMPLE_EVERY_MS) {
      return;
    }
    last = now;
    try {
      await sample();
    } catch (error) {
      if (!told) {
        told = true;
        runtime.out.stdout(`line sample failed, told once: ${errorMessage(error)}`);
      }
    }
  };
}

interface DispatcherRecord {
  readonly pid: number;
  readonly startedAt: string;
  /**
   * The entry script the dispatcher runs (`runtime.self.script`), which names its teamrig: the record of a teamrig
   * from before T4642 has none, and is then never asked to hand over.
   */
  readonly script?: string;
}

function parseDispatcher(text: string): DispatcherRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const [pid, startedAt, script] = [numberField(value, 'pid'), stringField(value, 'startedAt'), stringField(value, 'script')];
  if (pid === undefined || startedAt === undefined || !Number.isSafeInteger(pid)) {
    return undefined;
  }
  return script === undefined ? { pid, startedAt } : { pid, startedAt, script };
}

/** The record of the dispatcher this process runs as: its pid, its start, its script. */
function ownRecord(runtime: CliRuntime): string {
  return `${JSON.stringify({ pid: runtime.pid, startedAt: new Date(runtime.clock.now()).toISOString(), script: runtime.self.script })}\n`;
}

/**
 * Whether the dispatcher a record names still runs: its process is alive and, when the system shows its command
 * line, that line is a dispatcher's, so a later process that took a dead dispatcher's pid is not taken for it.
 */
async function dispatcherRuns(runtime: CliRuntime, record: DispatcherRecord): Promise<boolean> {
  if (!runtime.sessionProcesses.alive(record.pid)) {
    return false;
  }
  const info = await runtime.sessionProcesses.describe(record.pid);
  return info === undefined || info.commandLine === '' || info.commandLine.includes(DISPATCH_WORDS);
}

/** The live dispatcher the record `name` in the detached folder `dir` names, or undefined: a torn or missing record is none. */
async function liveRecord(runtime: CliRuntime, dir: string, name: string): Promise<DispatcherRecord | undefined> {
  const text = await runtime.files.read(join(dir, name));
  const record = text === undefined ? undefined : parseDispatcher(text);
  return record !== undefined && (await dispatcherRuns(runtime, record)) ? record : undefined;
}

/** The live dispatcher holding the detached folder `dir`, or undefined. */
async function liveDispatcher(runtime: CliRuntime, dir: string): Promise<DispatcherRecord | undefined> {
  return await liveRecord(runtime, dir, DISPATCHER_RECORD);
}

/** Whether `record` names a dispatcher of another teamrig than this process's: a record naming no script is no other. */
function ofAnotherTeamrig(runtime: CliRuntime, record: DispatcherRecord): boolean {
  return record.script !== undefined && record.script !== runtime.self.script;
}

/**
 * Whether a dispatcher of this process's teamrig runs, or waits for the folder: a parker then starts none, while a
 * dispatcher of another teamrig, such as the one installed before an upgrade, gets one of this teamrig to take over
 * (T4642), so a step runs on the teamrig its parker runs.
 */
async function dispatcherServes(runtime: CliRuntime, dir: string): Promise<boolean> {
  const holder = await liveDispatcher(runtime, dir);
  if (holder === undefined) {
    return false;
  }
  if (!ofAnotherTeamrig(runtime, holder)) {
    return true;
  }
  const waiting = await liveRecord(runtime, dir, DISPATCHER_NEXT);
  return waiting !== undefined && !ofAnotherTeamrig(runtime, waiting);
}

/**
 * Starts the dispatcher of the detached folder `dir` unless one of this teamrig runs or waits for the folder, hidden
 * and outliving this command. It gets this command's whole environment in memory, never on disk: the credentials
 * `delivery.passEnv` lets a step have come from it. Two parkers that both start one are settled by the dispatcher's
 * record (`holdFolder`): one runs on.
 */
export async function ensureDispatcher(runtime: CliRuntime, dir: string): Promise<string | undefined> {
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
export async function parkStep(runtime: CliRuntime, dir: string, step: ParkedStep): Promise<void> {
  const path = await park(runtime.files, parkedDirOf(dir), step);
  const problem = await ensureDispatcher(runtime, dir);
  if (problem !== undefined) {
    await runtime.files.remove(path);
    throw new RefusedError(`${step.what} did not start detached: ${problem}`);
  }
}

/** Takes the detached folder for this dispatcher: true when its record is now this process's. */
async function holdFolder(runtime: CliRuntime, dir: string): Promise<boolean> {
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
function logOutput(runtime: CliRuntime, log: string): Output & { flushed(): Promise<void> } {
  let tail = Promise.resolve();
  const write = (line: string): void => {
    tail = tail.then(() => runtime.files.append(log, `${line}\n`)).catch(() => undefined);
  };
  return { stdout: write, stderr: write, flushed: () => tail };
}

/**
 * The runtime a parked step runs in: its own folder, the dispatcher's environment under its own parked variables
 * (`dispatchedEnvOf`), its lines and its command's output in its log.
 */
function stepRuntimeOf(runtime: CliRuntime, step: ParkedStep, out: Output): CliRuntime {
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
async function runParked(runtime: CliRuntime, step: ParkedStep, runners: DetachedRunners): Promise<void> {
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
  } catch (error) {
    out.stdout(error instanceof RefusedError ? `REFUSED ${error.message}` : `FAILED ${errorMessage(error)}`);
  }
  await out.flushed();
}

/**
 * For a dispatcher that found the folder held by a live dispatcher of another teamrig (T4642): records itself as the
 * one waiting to take over and polls until the holder gives the folder up or ends. True once this process holds the
 * folder; false when the holder is of this teamrig, or another dispatcher waits in its place.
 */
async function awaitHandOver(runtime: CliRuntime, dir: string): Promise<boolean> {
  const holder = await liveDispatcher(runtime, dir);
  if (holder === undefined) {
    return await holdFolder(runtime, dir);
  }
  if (!ofAnotherTeamrig(runtime, holder)) {
    return false;
  }
  await runtime.files.write(join(dir, DISPATCHER_NEXT), ownRecord(runtime));
  runtime.out.stdout(`dispatcher pid ${runtime.pid} waits for dispatcher pid ${holder.pid} of ${holder.script ?? ''} to hand ${dir} over`);
  for (;;) {
    await runtime.sleep(DISPATCH_POLL_MS);
    if (await holdFolder(runtime, dir)) {
      return true;
    }
    const [now, waiting] = [await liveDispatcher(runtime, dir), await liveRecord(runtime, dir, DISPATCHER_NEXT)];
    if ((now !== undefined && !ofAnotherTeamrig(runtime, now)) || (waiting !== undefined && waiting.pid !== runtime.pid)) {
      return false;
    }
  }
}

/** The live dispatcher of another teamrig waiting to take the folder `dir` over, or undefined. */
async function takerOf(runtime: CliRuntime, dir: string): Promise<DispatcherRecord | undefined> {
  const waiting = await liveRecord(runtime, dir, DISPATCHER_NEXT);
  return waiting !== undefined && ofAnotherTeamrig(runtime, waiting) ? waiting : undefined;
}

/** Removes the waiting record once this process took the folder, unless a later dispatcher wrote its own there. */
async function dropOwnWait(runtime: CliRuntime, dir: string): Promise<void> {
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
 * A second dispatcher finds the first's record and ends at once, unless the first runs another teamrig (T4642): then
 * it waits, and the first, seeing it wait, takes no more steps, gives up the folder and ends once its own running
 * steps end, so a teamrig installed while the host stays busy still runs every step parked since. Given `sample`, it
 * samples the host lock's line once a minute while it holds the folder (T4266).
 */
export async function dispatch(runtime: CliRuntime, dir: string, runners: DetachedRunners, sample?: LineSampler): Promise<ExitCode> {
  if (!(await holdFolder(runtime, dir)) && !(await awaitHandOver(runtime, dir))) {
    runtime.out.stdout(`a dispatcher already runs for ${dir}`);
    return EXIT.ok;
  }
  await dropOwnWait(runtime, dir);
  runtime.out.stdout(`dispatcher pid ${runtime.pid} for ${dir}`);
  const running = new Set<Promise<void>>();
  const runningIds = new Set<string>();
  const pending = runPendingOf(runtime, dir, runningIds);
  const told = new Set<string>();
  const sampled = sample === undefined ? undefined : pacedSampler(runtime, sample);
  let handedTo: DispatcherRecord | undefined;
  for (;;) {
    if (handedTo === undefined) {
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
      const done: Promise<void> = runParked(runtime, step, runners).finally(() => {
        running.delete(done);
        runningIds.delete(step.id);
      });
      running.add(done);
    }
    // A step held for a run still to end keeps the dispatcher polling: that run is running here or, alive, elsewhere.
    if (claimed.steps.length === 0 && running.size === 0 && claimed.held === 0) {
      // The record goes before the last look: a step parked after that look finds no dispatcher and starts one. A
      // dispatcher that handed the folder over gave its record up already; the one there now is its taker's.
      if (handedTo === undefined) {
        await runtime.files.remove(join(dir, DISPATCHER_RECORD));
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
function runPendingOf(runtime: CliRuntime, dir: string, runningIds: ReadonlySet<string>): RunPending {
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
async function claimAndTell(runtime: CliRuntime, dir: string, told: Set<string>, sampled: (() => Promise<void>) | undefined, pending: RunPending): Promise<{ readonly steps: readonly ParkedStep[]; readonly held: number }> {
  await sampled?.();
  const claimed = await claimParked(runtime.files, parkedDirOf(dir), pending);
  for (const path of claimed.unreadable.filter((name) => !told.has(name))) {
    told.add(path);
    runtime.out.stdout(`left ${path}: it is no parked step`);
  }
  return claimed;
}
