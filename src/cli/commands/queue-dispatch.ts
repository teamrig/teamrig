import { join } from 'node:path';
import { OLDER_OFF_SWITCHES } from '../../composition/connector-switches.ts';
import { dispatchedEnvOf } from '../../core/child-env.ts';
import { errorMessage, isRecord, numberField, stringField } from '../../core/guards.ts';
import { compareVersions, parseVersion } from '../../core/release-version.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { AdoptedError, CLAIM_FORMAT, claimsDirOf, listClaims, writeClaim, type Claim } from '../../delivery/claims.ts';
import { trimRunLogs } from '../../delivery/detached-logs.ts';
import { DETACHED_COMMANDS, isDetachedCommand, parseRunRecord, RUN_RECORD_SUFFIX, runRecordPathOf, type DetachedCommand } from '../../delivery/detached-runs.ts';
import { claimParked, hasParked, park, parkedDirOf, parkedPathOf, parseParked, type HoldStep, type ParkedStep, type RunPending } from '../../delivery/parked.ts';
import type { RunInProcess } from '../../delivery/host-lock.ts';
import { readRunEnd } from '../../delivery/run-ends.ts';
import { TicketReads } from '../../delivery/ticket-reads.ts';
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

/** Where the dispatcher's own log moves once full (T8087); no run's id makes this name, so no trim takes it for a run's log. */
export const DISPATCHER_PREVIOUS_LOG = 'dispatcher.previous.log';

/** How often the dispatcher looks for newly parked steps: a parked step joins the host lock's line within this. */
export const DISPATCH_POLL_MS = 2_000;

/** The switch that runs `queue` as the dispatcher, the words a dispatcher's command line holds. */
export const DISPATCH_SWITCH = 'dispatch';
const DISPATCH_WORDS = `queue --${DISPATCH_SWITCH}`;

/** How often the dispatcher samples the host lock's line while it runs (T4266): once a minute. */
export const LINE_SAMPLE_EVERY_MS = 60_000;

/** How often the dispatcher trims the logs of ended runs while it holds the folder (T8087): once an hour. */
export const LOG_TRIM_EVERY_MS = 60 * 60_000;

const BYTES_PER_MIB = 1024 * 1024;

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

/** Takes the tickets of `runs`, as the dispatchers they were adopted from hold them, out of the host lock's line (T7971), given in by the queue command. */
export type LineLeaver = (runs: readonly RunInProcess[]) => Promise<void>;

/** Work the dispatcher repeats beside its steps: how often at most, and what its log calls it when it fails. */
interface PacedWork {
  readonly name: string;
  readonly everyMs: number;
  readonly run: () => Promise<void>;
}

/**
 * Runs `work` at most once every `everyMs`, and tells only its first failure in the dispatcher's log: no step needs
 * what such work leaves, so a failed one never stops a step.
 */
function paced(runtime: CliRuntime, work: PacedWork): () => Promise<void> {
  let last: number | undefined;
  let told = false;
  return async () => {
    const now = runtime.clock.now();
    if (last !== undefined && now - last < work.everyMs) {
      return;
    }
    last = now;
    try {
      await work.run();
    } catch (error) {
      if (!told) {
        told = true;
        runtime.out.stdout(`${work.name} failed, told once: ${errorMessage(error)}`);
      }
    }
  };
}

/** Removes the logs of long-ended runs from the detached folder `dir`, telling how many went when any did (T8087). */
async function trimLogs(runtime: CliRuntime, dir: string): Promise<void> {
  const { removed, bytes, failure } = await trimRunLogs(runtime.files, dir, runtime.clock.now());
  if (removed > 0) {
    runtime.out.stdout(`removed ${removed} log(s) of ended runs, ${(bytes / BYTES_PER_MIB).toFixed(1)} MiB`);
  }
  if (failure !== undefined) {
    throw new Error(failure);
  }
}

export interface DispatcherRecord {
  readonly pid: number;
  readonly startedAt: string;
  /**
   * The entry script the dispatcher runs (`runtime.self.script`): the record of a teamrig from before T4642 has none,
   * and is then never asked to hand over.
   */
  readonly script?: string;
  /**
   * The teamrig release the dispatcher runs (T7740), which names its teamrig: one release under two install paths
   * is one teamrig. The record of a teamrig from before T7740 has none, and its script names it then.
   */
  readonly version?: string;
}

/** A dispatcher record's fields, or undefined for a torn or foreign text. */
export function parseDispatcher(text: string): DispatcherRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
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
function ownRecord(runtime: CliRuntime): string {
  return `${JSON.stringify({ pid: runtime.pid, startedAt: new Date(runtime.clock.now()).toISOString(), script: runtime.self.script, version: KIT_VERSION })}\n`;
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

/** A teamrig dispatcher's command line: a teamrig entry script (`dist/cli/main.js`) run as `queue --dispatch` and nothing more. */
const DISPATCHER_LINE = /[\\/]dist[\\/]cli[\\/]main\.js"?\s+queue\s+--dispatch\s*$/;

/** Whether `commandLine` is a teamrig dispatcher's: an empty line, which the system shows for another user's process, is not. */
export function isDispatcherLine(commandLine: string): boolean {
  return DISPATCHER_LINE.test(commandLine.trim());
}

/** Whether the dispatcher `pid` runs a step of the detached folder `dir`: a run record there names it, waiting for its turn or running. */
async function runsAStep(runtime: CliRuntime, dir: string, pid: number): Promise<boolean> {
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
async function retireOlder(runtime: CliRuntime, dir: string, name: string, failed: Set<number>): Promise<void> {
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
  } else if (!failed.has(record.pid)) {
    failed.add(record.pid);
    runtime.out.stdout(`could not stop dispatcher pid ${record.pid} of ${record.script ?? ''}, an older teamrig: ${ended.error}`);
  }
}

/**
 * Stops the folder's holder and its waiting taker where either is an older teamrig's dispatcher running no step
 * (`retireOlder`); `failed` holds the pids whose stop failed and was told.
 */
async function retireOlderDispatchers(runtime: CliRuntime, dir: string, failed: Set<number>): Promise<void> {
  await retireOlder(runtime, dir, DISPATCHER_RECORD, failed);
  await retireOlder(runtime, dir, DISPATCHER_NEXT, failed);
}

/**
 * How the release `record` names stands to this process's (T7740): negative when older, zero when the same, positive
 * when newer; undefined when the record names no release.
 */
function releaseOrder(record: DispatcherRecord): number | undefined {
  const [theirs, own] = [record.version === undefined ? undefined : parseVersion(record.version), parseVersion(KIT_VERSION)];
  return theirs === undefined || own === undefined ? undefined : compareVersions(theirs, own);
}

/**
 * Whether `record` names a dispatcher of an older teamrig than this process's, which this one takes the folder over
 * from (T4642): an older release, or one from before T7740 that names no release but another script. One release
 * under two install paths is no older teamrig, and nor is a newer one, so the folder never goes back and forth
 * between two teamrigs in use at once (T7740). A record naming no script, from before T4642, is never older.
 */
function ofOlderTeamrig(runtime: CliRuntime, record: DispatcherRecord): boolean {
  if (record.script === undefined) {
    return false;
  }
  const order = releaseOrder(record);
  return order === undefined ? record.version === undefined && record.script !== runtime.self.script : order < 0;
}

/** Whether `record` names a dispatcher of a newer teamrig release than this process's (T7740), which this one hands the folder to. */
function ofNewerTeamrig(record: DispatcherRecord): boolean {
  const order = releaseOrder(record);
  return order !== undefined && order > 0;
}

/**
 * Whether a dispatcher of this process's teamrig or a newer one runs, or waits for the folder: a parker then starts
 * none, while a dispatcher of an older teamrig, such as the one installed before an upgrade, gets one of this teamrig
 * to take over (T4642), so a step runs on the newest teamrig that parked one.
 */
async function dispatcherServes(runtime: CliRuntime, dir: string): Promise<boolean> {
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
 * The last line a parked step's run that broke off leaves in its log: an adopted one (T7748) only says so, as its
 * adopter runs the step under the same id and log and ends it with its own last line.
 */
function endOfParked(error: unknown): string {
  if (error instanceof AdoptedError) {
    return error.message;
  }
  return error instanceof RefusedError ? `REFUSED ${error.message}` : `FAILED ${errorMessage(error)}`;
}

/** The switch the dispatcher adds to a step it runs under its claim (T7748), which the run removes at its turn. */
const CLAIMED_SWITCH = 'claimed';

/** How the dispatcher runs a step it took: under its claim's file, and for an adopted one at its first arrival in the line. */
interface Taking {
  readonly claim: string | undefined;
  readonly arrivedAt?: number;
}

/** `argv` with the dispatcher's `words` before its command's `--`, so they stay the run's own arguments. */
function withDispatcherWords(argv: readonly string[], words: readonly string[]): readonly string[] {
  const end = argv.indexOf('--');
  return end === -1 ? [...argv, ...words] : [...argv.slice(0, end), ...words, ...argv.slice(end)];
}

/**
 * The words the dispatcher adds to a step it runs (T7748): `--claimed` under its claim, and an adopted step's first
 * arrival as `--arrived-at` where its command takes one and its step names none, so it keeps its place in the line.
 */
function dispatcherWordsOf(runner: DetachedRunner, args: ParsedArgs, taking: Taking): readonly string[] {
  const claimed = taking.claim === undefined ? [] : [`--${CLAIMED_SWITCH}`];
  const keepsPlace = taking.arrivedAt !== undefined && runner.flags.includes('arrived-at') && !args.flags.has('arrived-at');
  return keepsPlace ? [...claimed, '--arrived-at', String(taking.arrivedAt)] : claimed;
}

/** Removes this dispatcher's claim on a step whose run ended: its run removed it already unless it never reached its turn. */
async function dropClaim(runtime: CliRuntime, claim: string | undefined): Promise<void> {
  if (claim === undefined) {
    return;
  }
  try {
    await runtime.files.remove(claim);
  } catch (error) {
    runtime.out.stdout(`could not remove the claim ${claim}: ${errorMessage(error)}`);
  }
}

/**
 * Runs one parked step as its detached run would, every end of it in its log, never failing the dispatcher. Its
 * arguments are read with its own command's flags and refused unless they are a detached run of a command in
 * `runners`, as a parked step is a file anyone can write; one naming `--claimed` itself is refused too, as only the
 * dispatcher sets it (T7748). Its claim goes once the run ended.
 */
async function runParked(runtime: CliRuntime, step: ParkedStep, runners: DetachedRunners, taking: Taking): Promise<void> {
  const out = logOutput(runtime, step.log);
  try {
    const [command, ...rest] = step.argv;
    if (!isDetachedCommand(command)) {
      throw new UsageError(`a parked step runs only a detached ${DETACHED_COMMANDS.join(' or ')} run: ${step.argv.join(' ')}`);
    }
    const runner = runners[command];
    const read = (argv: readonly string[]): ParsedArgs => parseArgs([command, ...argv], { [command]: runner.flags }, { [command]: runner.switches }, {}, new Set(['queue']));
    const parked = read(rest);
    if (!parked.flags.has('detached-run')) {
      throw new UsageError(`a parked step runs only a detached ${DETACHED_COMMANDS.join(' or ')} run: ${step.argv.join(' ')}`);
    }
    if (parked.switches.has(CLAIMED_SWITCH)) {
      throw new UsageError(`a parked step never names --${CLAIMED_SWITCH}, which only the dispatcher sets: ${step.argv.join(' ')}`);
    }
    const words = dispatcherWordsOf(runner, parked, taking);
    await runner.run(words.length === 0 ? parked : read(withDispatcherWords(rest, words)), stepRuntimeOf(runtime, step, out));
  } catch (error) {
    out.stdout(endOfParked(error));
  }
  await out.flushed();
  await dropClaim(runtime, taking.claim);
}

/** This dispatcher's claim on `step`, taken now. */
function ownClaimOf(runtime: CliRuntime, step: ParkedStep): Claim {
  return { v: CLAIM_FORMAT, pid: runtime.pid, version: KIT_VERSION, script: runtime.self.script, claimedAt: new Date(runtime.clock.now()).toISOString(), step };
}

/**
 * Writes this dispatcher's claim on `step` in the detached folder `dir` (T7748); undefined, said in its log, when it
 * cannot be written: the step then runs unclaimed, which no newer dispatcher adopts, rather than not at all.
 */
async function writeOwnClaim(runtime: CliRuntime, dir: string, step: ParkedStep): Promise<string | undefined> {
  try {
    return await writeClaim(runtime.files, claimsDirOf(dir), ownClaimOf(runtime, step));
  } catch (error) {
    runtime.out.stdout(`could not write the claim on step ${step.id}, which runs unclaimed: ${errorMessage(error)}`);
    return undefined;
  }
}

/** A step this dispatcher adopted from another one's claim (T7748): what it runs, under which claim, from which dispatcher. */
export interface AdoptedStep {
  readonly step: ParkedStep;
  /** This dispatcher's claim on it. */
  readonly claim: string;
  /** When the step first joined the host lock's line, the run record's start: its adopted run keeps that place. */
  readonly arrivedAt: number | undefined;
  /**
   * The pid of the live dispatcher it came from, which is stopped once no claim or run record names it; undefined for
   * a step whose dispatcher ended before its run began.
   */
  readonly from: number | undefined;
}

/** The epoch ms of the ISO time `at`, or undefined when it is none or later than `now`. */
function arrivalOf(at: string, now: number): number | undefined {
  const ms = Date.parse(at);
  return Number.isSafeInteger(ms) && ms > 0 && ms <= now ? ms : undefined;
}

/**
 * What a claim is to this dispatcher (T7748): `waiting`, a live older teamrig's dispatcher holds a run still waiting
 * for its turn, adopted at its first arrival; `orphan`, its dispatcher ended after it took the step and before its run
 * began, so nothing else names the step and it is adopted as new; `stale`, its dispatcher ended and a run record or
 * end names the step, so the sweep tells that run and the claim only goes; `left`, anything else, held or settling.
 */
type ClaimState =
  | { readonly kind: 'waiting'; readonly arrivedAt: number | undefined }
  | { readonly kind: 'orphan' }
  | { readonly kind: 'stale' }
  | { readonly kind: 'left' };

const LEFT: ClaimState = { kind: 'left' };

/**
 * Whether the dispatcher `pid` that wrote a claim has ended: its process is gone, or the pid now runs a process the
 * system shows as no teamrig dispatcher. A pid whose command line it cannot read is taken as still running.
 */
async function holderEnded(runtime: CliRuntime, pid: number): Promise<boolean> {
  if (!runtime.sessionProcesses.alive(pid)) {
    return true;
  }
  const info = await runtime.sessionProcesses.describe(pid);
  return info !== undefined && info.commandLine !== '' && !isDispatcherLine(info.commandLine);
}

/** The state of `claim` in the detached folder `dir` (`ClaimState`). */
async function claimStateOf(runtime: CliRuntime, dir: string, claim: Claim): Promise<ClaimState> {
  if (claim.pid === runtime.pid) {
    return LEFT;
  }
  const text = await runtime.files.read(runRecordPathOf(dir, claim.step.id));
  const record = text === undefined ? undefined : parseRunRecord(text);
  if (await holderEnded(runtime, claim.pid)) {
    // A run record is written before the run starts waiting: with none and no end, the step never ran anywhere.
    const named = record !== undefined || (await readRunEnd(runtime.files, dir, claim.step.id)) !== undefined;
    return named ? { kind: 'stale' } : { kind: 'orphan' };
  }
  const holder: DispatcherRecord = { pid: claim.pid, startedAt: claim.claimedAt, script: claim.script, version: claim.version };
  const info = await runtime.sessionProcesses.describe(claim.pid);
  if (!ofOlderTeamrig(runtime, holder) || info === undefined || !isDispatcherLine(info.commandLine)) {
    return LEFT;
  }
  if (record === undefined || record.pid !== claim.pid || record.runningAt !== undefined) {
    return LEFT;
  }
  return { kind: 'waiting', arrivedAt: arrivalOf(record.startedAt, runtime.clock.now()) };
}

/**
 * Takes the step of the claim at `path` over under this dispatcher's own claim: it writes its own claim, then removes
 * the old one, and only the remover holds the step, as the old run removes that same claim at its turn and lets the
 * turn go when it finds it gone. Its own claim, or undefined when it could not write one or another removed the old
 * claim first. A dispatcher killed between the two leaves its own claim, which the next one takes as an orphan.
 */
async function takeOver(runtime: CliRuntime, dir: string, path: string, step: ParkedStep): Promise<string | undefined> {
  const own = await writeOwnClaim(runtime, dir, step);
  if (own === undefined) {
    return undefined;
  }
  if (!(await runtime.files.remove(path))) {
    await runtime.files.remove(own);
    return undefined;
  }
  return own;
}

/**
 * Adopts every step another dispatcher claims that would otherwise wait on it (T7748): a live dispatcher of an older
 * teamrig's while its run still waits for its turn, and an ended dispatcher's taken before its run began, which
 * nothing else names, so a dispatcher killed between taking a step and its run record loses no step. An ended
 * dispatcher's claim whose run has a record or an end is removed: the sweep tells that run. So is an ended
 * dispatcher's claim on a step a live one claims too, as an adopter killed between its two writes leaves both: a step
 * runs once. The steps this call adopted, for the caller to run under the same id and log; exported so `teamrig
 * cleanup` merges dispatchers the same way.
 */
export async function adoptWaitingSteps(runtime: CliRuntime, dir: string): Promise<readonly AdoptedStep[]> {
  const claims = await listClaims(runtime.files, claimsDirOf(dir));
  const states = await Promise.all(claims.map(async ({ claim }) => await claimStateOf(runtime, dir, claim)));
  // The steps a live dispatcher, this one included, still claims: an ended one's claim on one of them only goes.
  const held = new Set(claims.filter((_, at) => states[at]?.kind === 'left' || states[at]?.kind === 'waiting').map(({ claim }) => claim.step.id));
  const adopted: AdoptedStep[] = [];
  for (const [at, { path, claim }] of claims.entries()) {
    const state = states[at];
    if (state === undefined || state.kind === 'left') {
      continue;
    }
    if (state.kind === 'stale' || (state.kind === 'orphan' && held.has(claim.step.id))) {
      await runtime.files.remove(path);
      continue;
    }
    const own = await takeOver(runtime, dir, path, claim.step);
    if (own === undefined) {
      continue;
    }
    if (state.kind === 'orphan') {
      held.add(claim.step.id);
      runtime.out.stdout(`adopted step ${claim.step.id} of dispatcher pid ${claim.pid}, which ended before its run began`);
      adopted.push({ step: claim.step, claim: own, arrivedAt: undefined, from: undefined });
    } else {
      runtime.out.stdout(`adopted waiting step ${claim.step.id} from dispatcher pid ${claim.pid} of ${claim.script}`);
      adopted.push({ step: claim.step, claim: own, arrivedAt: state.arrivedAt, from: claim.pid });
    }
  }
  return adopted;
}

/**
 * Takes the old copy of each step in `adopted` out of the host lock's line (T7971): its dispatcher may live on for as
 * long as a step of its own runs, and the copy would hold a second place meanwhile. Called once the old claim is gone,
 * so the old run finds it is no longer its step's and ends without recording that the step was withdrawn. A failure
 * is said in the log and stops nothing: the old copy then lets its turn go when it comes, as its claim is gone.
 */
async function leaveOldPlaces(runtime: CliRuntime, adopted: readonly AdoptedStep[], leave: LineLeaver): Promise<void> {
  const runs = adopted.flatMap(({ step, from }) => (from === undefined ? [] : [{ pid: from, run: step.id }]));
  if (runs.length === 0) {
    return;
  }
  try {
    await leave(runs);
  } catch (error) {
    runtime.out.stdout(`could not take ${runs.length} adopted step(s) out of their old place in the line: ${errorMessage(error)}`);
  }
}

/**
 * Stops each dispatcher in `from` that this one adopted steps from (T7748), once no claim or run record of the
 * detached folder `dir` names it: its adopted runs then wait in it for nothing, as their records name the adopter.
 * One still running a step of its own, or holding a claim not adopted, is left until it holds none. A pid that ended
 * or is no dispatcher now leaves `from`; a failed stop is tried again at each poll and told once (`failed`).
 */
export async function retireAdopted(runtime: CliRuntime, dir: string, from: Set<number>, failed: Set<number>): Promise<void> {
  const claims = await listClaims(runtime.files, claimsDirOf(dir));
  for (const pid of [...from]) {
    const info = runtime.sessionProcesses.alive(pid) ? await runtime.sessionProcesses.describe(pid) : undefined;
    if (info === undefined || !isDispatcherLine(info.commandLine)) {
      from.delete(pid);
      continue;
    }
    if (claims.some(({ claim }) => claim.pid === pid) || (await runsAStep(runtime, dir, pid))) {
      continue;
    }
    const ended = await runtime.sessionProcesses.end(pid, 'force');
    if (ended.kind !== 'failed') {
      from.delete(pid);
      runtime.out.stdout(`stopped dispatcher pid ${pid}, whose waiting steps this one adopted`);
    } else if (!failed.has(pid)) {
      failed.add(pid);
      runtime.out.stdout(`could not stop dispatcher pid ${pid}, whose waiting steps this one adopted: ${ended.error}`);
    }
  }
}

/**
 * For a dispatcher that found the folder held by a live dispatcher of an older teamrig (T4642): records itself as the
 * one waiting to take over and polls until the holder gives the folder up or ends. True once this process holds the
 * folder; false when the holder is of this teamrig or a newer one, or one of those waits already or in its place.
 * `failed` holds the pids of older dispatchers whose stop failed and was told (`retireOlder`).
 */
async function awaitHandOver(runtime: CliRuntime, dir: string, failed: Set<number>): Promise<boolean> {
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
async function takerOf(runtime: CliRuntime, dir: string): Promise<DispatcherRecord | undefined> {
  const waiting = await liveRecord(runtime, dir, DISPATCHER_NEXT);
  return waiting !== undefined && ofNewerTeamrig(waiting) ? waiting : undefined;
}

/**
 * Whether the folder `dir`, given up by this dispatcher, is still free with a live taker polling for it (T7740): this
 * one then leaves it free, as taking it back would beat the taker to it at every poll and hand it over again.
 */
async function takerStillComing(runtime: CliRuntime, dir: string): Promise<boolean> {
  return (await liveDispatcher(runtime, dir)) === undefined && (await takerOf(runtime, dir)) !== undefined;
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
 * A second dispatcher finds the first's record and ends at once, unless the first runs an older teamrig release
 * (T4642, T7740): then it waits, and the first, seeing it wait, takes no more steps, gives up the folder and ends once
 * its own running steps end, so a teamrig installed while the host stays busy still runs every step parked since. One
 * release under two install paths is one teamrig, and the folder never goes back to an older one, so two teamrigs in
 * use at once never stack dispatchers; a dispatcher that gave the folder up leaves it free while its taker lives,
 * rather than beat the taker to it at every poll (T7740). Each step it takes runs under its claim (T7748), and at
 * each poll it adopts the steps an older teamrig's live dispatcher claims while their runs still wait for their turn,
 * runs them under the same id and log at their first place in the line, and stops that dispatcher once nothing names
 * it, so an older dispatcher's waiting steps never wait on its retiring. The steps it runs share their reads of the
 * line's tickets (T7997), so its load does not grow with each step that waits. Given `sample`, it samples the host lock's
 * line once a minute while it holds the folder (T4266). Given `leave`, it takes each adopted step's old copy out of the
 * line before it runs the step (T7971). Once an hour while it holds the folder it trims the logs of ended runs
 * (T8087), beside its steps, so none waits for that; it ends only after a trim under way.
 */
export async function dispatch(runtime: CliRuntime, dir: string, runners: DetachedRunners, sample?: LineSampler, leave?: LineLeaver): Promise<ExitCode> {
  const failedStops = new Set<number>();
  await retireOlderDispatchers(runtime, dir, failedStops);
  if (!(await holdFolder(runtime, dir)) && !(await awaitHandOver(runtime, dir, failedStops))) {
    runtime.out.stdout(`a dispatcher already runs for ${dir}`);
    return EXIT.ok;
  }
  await dropOwnWait(runtime, dir);
  runtime.out.stdout(`dispatcher pid ${runtime.pid} for ${dir}`);
  const running = new Set<Promise<void>>();
  const runningIds = new Set<string>();
  const pending = runPendingOf(runtime, dir, runningIds);
  const told = new Set<string>();
  const sampled = sample === undefined ? undefined : paced(runtime, { name: 'line sample', everyMs: LINE_SAMPLE_EVERY_MS, run: sample });
  const trimmed = paced(runtime, { name: 'log trim', everyMs: LOG_TRIM_EVERY_MS, run: () => trimLogs(runtime, dir) });
  let trimming = Promise.resolve();
  const adoptedFrom = new Set<number>();
  const stepsRuntime: CliRuntime = { ...runtime, ticketReads: new TicketReads(runtime.files, runtime.clock) };
  const start = (step: ParkedStep, taking: Taking): void => {
    runningIds.add(step.id);
    const done: Promise<void> = runParked(stepsRuntime, step, runners, taking).finally(() => {
      running.delete(done);
      runningIds.delete(step.id);
    });
    running.add(done);
  };
  let handedTo: DispatcherRecord | undefined;
  for (;;) {
    if (handedTo === undefined) {
      const taken = await adoptWaitingSteps(runtime, dir);
      if (leave !== undefined) {
        await leaveOldPlaces(runtime, taken, leave);
      }
      for (const adopted of taken) {
        if (adopted.from !== undefined) {
          adoptedFrom.add(adopted.from);
        }
        start(adopted.step, adopted.arrivedAt === undefined ? { claim: adopted.claim } : { claim: adopted.claim, arrivedAt: adopted.arrivedAt });
      }
      await retireAdopted(runtime, dir, adoptedFrom, failedStops);
      await retireOlderDispatchers(runtime, dir, failedStops);
      handedTo = await takerOf(runtime, dir);
      if (handedTo !== undefined) {
        await runtime.files.remove(join(dir, DISPATCHER_RECORD));
        runtime.out.stdout(`hands ${dir} to dispatcher pid ${handedTo.pid} of ${handedTo.script ?? ''}; ends once its ${running.size} running step(s) end`);
      }
    }
    if (handedTo === undefined) {
      trimming = trimming.then(trimmed);
    }
    const claimed = handedTo === undefined ? await claimAndTell(runtime, dir, told, sampled, pending) : { steps: [], held: 0 };
    for (const { step, claim } of claimed.steps) {
      runtime.out.stdout(`running parked step ${step.id}: ${step.what}`);
      start(step, { claim });
    }
    // A step held for a run still to end keeps the dispatcher polling: that run is running here or, alive, elsewhere.
    if (claimed.steps.length === 0 && running.size === 0 && claimed.held === 0) {
      // The record goes before the last look: a step parked after that look finds no dispatcher and starts one. A
      // dispatcher that handed the folder over gave its record up already; the one there now is its taker's, and
      // until its taker holds the folder, this one waits for that rather than taking it back.
      if (handedTo === undefined) {
        await runtime.files.remove(join(dir, DISPATCHER_RECORD));
      } else if (await takerStillComing(runtime, dir)) {
        await runtime.sleep(DISPATCH_POLL_MS);
        continue;
      }
      if (!(await hasParked(runtime.files, parkedDirOf(dir), told)) || !(await holdFolder(runtime, dir))) {
        await trimming;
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

/** A parked step this dispatcher took, with its claim's file, none when the claim could not be written. */
interface TakenStep {
  readonly step: ParkedStep;
  readonly claim: string | undefined;
}

/**
 * Samples the line when due, then claims every parked step, each under this dispatcher's claim written before its
 * parked file goes (T7748), naming once each file that is no parked step.
 */
async function claimAndTell(runtime: CliRuntime, dir: string, told: Set<string>, sampled: (() => Promise<void>) | undefined, pending: RunPending): Promise<{ readonly steps: readonly TakenStep[]; readonly held: number }> {
  await sampled?.();
  const claims = new Map<string, string>();
  const hold: HoldStep = async (step) => {
    const claim = await writeOwnClaim(runtime, dir, step);
    if (claim !== undefined) {
      claims.set(step.id, claim);
    }
    return claim;
  };
  const claimed = await claimParked(runtime.files, parkedDirOf(dir), pending, hold);
  for (const path of claimed.unreadable.filter((name) => !told.has(name))) {
    told.add(path);
    runtime.out.stdout(`left ${path}: it is no parked step`);
  }
  return { steps: claimed.steps.map((step) => ({ step, claim: claims.get(step.id) })), held: claimed.held };
}
