import { QUEUE_TTL_MARGIN_MINUTES } from '../../config/defaults.ts';
import type { Roster } from '../../config/roster.ts';
import type { QueueConfig } from '../../config/types.ts';
import { busyText, holderText, isHeavyShare, underLock, waitText, type HostLock, type HostLockInfo, type StepNeed, type Taking } from '../../delivery/host-lock.ts';
import { parseLedger } from '../../delivery/ledger.ts';
import { teamRequestsOf } from '../../delivery/line-requests.ts';
import { burstRushOf } from '../../delivery/line-rush.ts';
import { pipelineFrozenRefusal } from '../../delivery/pipeline-freezes.ts';
import { deliveryPlaces, detachedDirOf, detachedLogOf } from '../../delivery/places.ts';
import { queueJson } from './queue-json.ts';
import { passOf, PRE_PUSH_MAX_WAIT_MS, recordPass, type CheckedTree, type CleanTree } from '../../delivery/push-pass.ts';
import { isStepKind, kindOfCommand, processRequest, STEP_KINDS, takesShipSlot, takesWholeHost, taskOfLabel, type LineRequest, type ProcessRequest, type RequestSource, type StepKind } from '../../delivery/process-request.ts';
import { nestedRunMinutes, runLimitOf } from '../../delivery/cpu-fit.ts';
import { startIdleOf } from '../../delivery/cpu.ts';
import { recordRefusal, recordRefusalAlways, runRecorded, type RefusalMark, type StepOwner } from '../../delivery/recorded-step.ts';
import { treeFieldsOf, treeHeader, treeText, type RunTree } from '../../delivery/run-tree.ts';
import { smallReserveOf } from '../../delivery/memory-gate.ts';
import { stepFolderOf } from '../../delivery/step-folder.ts';
import { stepNeedOf, type NeedAsk } from '../../delivery/step-need.ts';
import { causeOfLockWait, WaitLog } from '../../delivery/wait-log.ts';
import { waitForFollows } from '../../delivery/follow-waits.ts';
import { afterFlagOf, followLookOf, followsOf } from '../follow-look.ts';
import { queueCutoffReason, minutesText } from '../../delivery/schedule.ts';
import { endedText, startedByGit, type StarterWatching } from '../../delivery/starter-watch.ts';
import { exitCodeOf, STOPPED_EXIT, TIMED_OUT_EXIT, type StepEnd, type StepRequest } from '../../delivery/steps.ts';
import type { KitConfig } from '../../config/types.ts';
import { stopOnSignal } from '../../core/ending-signals.ts';
import { errorMessage } from '../../core/guards.ts';
import { isTransientFileError } from '../../core/retry.ts';
import { heldBackCredentials, withoutCredentials } from '../../core/child-env.ts';
import { MERGE_FLAGS, MERGE_SWITCHES } from './merge-args.ts';
import { QUEUE_FLAGS, QUEUE_SWITCHES } from './queue-args.ts';
import { afterRunOf, afterRunRefusal, refuseUnknownRun } from './queue-after-run.ts';
import { DISPATCH_SWITCH, dispatch, type DetachedRunners } from './queue-dispatch.ts';
import { teamLineLeaver } from './queue-line-leaver.ts';
import { teamLineSampler } from './queue-line-sampler.ts';
import { stepGuardRefusal, stepGuardRefusalNow } from './queue-step-guards.ts';
import { ENV, type Env } from '../../core/home.ts';
import type { TimeZone } from '../../core/zone.ts';
import { BLOCKER_PRIORITY_ID, TASK_ID } from '../../register/model.ts';
import { JsonlEventLog } from '../../register/store.ts';
import { commandLine } from '../../test-run/shell.ts';
import { requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { followWaitsOf, hostLockOf, logLineOf, type Say } from '../delivery-ports.ts';
import { localWhyOf, refuseCiRepeat, refuseSecretWhy, withLocalWhy, withoutLocalWhy } from '../ci-repeat-check.ts';
import { lineAdmissionOf } from '../line-admission.ts';
import { identityOf } from '../host.ts';
import { sessionRef, shellWordsOf } from '../inputs.ts';
import { openTeamKit, requireConfig, rosterOf, sessionIdOf, teamZone, type Kit } from '../kit.ts';
import { parentLockOf } from '../parent-lock.ts';
import { hiddenVariablesOf } from '../secret-env.ts';
import { EXIT, RefusedError, WithdrawnError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { rerunAdvice, stoppedWhileWaiting, unlessStopped, watchStarters } from '../stoppable.ts';
import { tabCallerOf } from '../ship-approval.ts';
import {
  SHIP_TOOL_READS,
  SHIP_TOOL_REREAD_MS,
  shipKindRefusal,
  shipSlotRepoOf,
  shipTaskOfWords,
  shipToolMerges,
  shipToolOfWords,
  shipToolPinOf,
  shipToolStartRead,
  shipToolStartRefusal,
  unreadShipToolText,
  type ShipToolRead,
} from '../ship-role-check.ts';
import { postUrgentLine } from '../urgent-line.ts';
import { linkedInstallCheck } from '../../worktree/linked-install.ts';
import { arrivedAtOf, claimedOf, detachedIdOf, detachedPlacesOf, detachedReporting, detachedRunIdOf, refuseAdopted, reportError, startDetached, unwatched, UNREPORTED, type DetachedPlaces, type Reporting } from './detached-run.ts';
import { envSession, markedSessionOf } from './hook-input.ts';

const MINUTE_MS = 60_000;

/** The word a step's line starts with once it runs, after any wait for its turn; `teamrig test` times a queued run's silence from it. */
export const STEP_RUNNING = 'running: ';

/**
 * `--max-minutes`: whole minutes from 1 to the lock's TTL less its margin, so the step never outlives its lock, and for
 * a small step to `smallMaxRunMinutes`, so a step that shares the host stays short; unset, the config's.
 */
function maxRunMinutesOf(args: ParsedArgs, config: QueueConfig, small: boolean): number {
  const text = args.flags.get('max-minutes');
  if (text === undefined) {
    return small ? config.smallMaxRunMinutes : config.maxRunMinutes;
  }
  const minutes = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (small) {
    if (!(minutes >= 1 && minutes <= config.smallMaxRunMinutes)) {
      throw new UsageError(`--max-minutes with --small is a whole number from 1 to ${config.smallMaxRunMinutes} (delivery.queue.smallMaxRunMinutes): a longer step runs without --small`);
    }
    return minutes;
  }
  const longest = config.lockTtlMinutes - QUEUE_TTL_MARGIN_MINUTES;
  if (!(minutes >= 1 && minutes <= longest)) {
    throw new UsageError(`--max-minutes is a whole number from 1 to ${longest} (delivery.queue.lockTtlMinutes less ${QUEUE_TTL_MARGIN_MINUTES})`);
  }
  return minutes;
}

/** `--kind`: one of STEP_KINDS; unset, the kind the command's words show (`kindOfCommand`). */
function kindOf(args: ParsedArgs, words: readonly string[]): StepKind {
  const text = args.flags.get('kind');
  if (text === undefined) {
    return kindOfCommand(words);
  }
  if (!isStepKind(text)) {
    throw new UsageError(`--kind is one of ${STEP_KINDS.join(', ')}`);
  }
  return text;
}

/** `--task`: a register task id; unset, the first one the label names (`taskOfLabel`), if any. */
function taskOf(args: ParsedArgs, what: string): string | undefined {
  const text = args.flags.get('task');
  if (text === undefined) {
    return taskOfLabel(what);
  }
  if (!TASK_ID.test(text)) {
    throw new UsageError(`--task is a register task id, such as T12`);
  }
  return text;
}

/** `--memory-mb`: the MB the step declares it needs, a whole number from 1; unset, none (`stepNeedOf` learns it). */
function declaredMbOf(args: ParsedArgs): number | undefined {
  const text = args.flags.get('memory-mb');
  if (text === undefined) {
    return undefined;
  }
  const mb = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(Number.isSafeInteger(mb) && mb >= 1)) {
    throw new UsageError('--memory-mb is a whole number of MB from 1');
  }
  return mb;
}

/** What the step asks for besides its label, recorded on its start and refusal records. */
function requestOf(args: ParsedArgs, words: readonly string[], what: string): ProcessRequest {
  return processRequest(kindOf(args, words), taskOf(args, what));
}

/**
 * `request`, given the task its ship tool ships (`shipped`) when neither `--task` nor its label names one (T3286): a
 * ship line names none, so its ticket would take the default class and no priority. Read only for a step that queues.
 */
function withShipTask(request: ProcessRequest, shipped: () => string | undefined): ProcessRequest {
  const task = request.task ?? shipped();
  return task === request.task ? request : processRequest(request.kind, task);
}

/**
 * `line`, for a step that holds the ship slot, with the repository it moves (#1711, `shipSlotRepoOf`), so a ship of
 * another repository passes it. Left as it is for any other step, and for one whose repository is in doubt, which then
 * holds the slot of every repository.
 */
function withRepo(line: LineRequest, repoOf: () => string | undefined): LineRequest {
  const repo = takesShipSlot(line.kind) ? repoOf() : undefined;
  return repo === undefined || repo === '' ? line : { ...line, repo };
}

/**
 * The CPU priority of a step that took its turn: normal for a blocker's (T7966), as below normal a busy host gives its
 * checks no CPU until a time limit fails them; else none, so it runs below normal. The task is read again, since it may
 * have been raised to a blocker, or lowered from one, while its step waited; a register busy at that moment says nothing
 * of the task, so the priority the step queued with stands.
 */
async function cpuOf(requests: RequestSource, line: LineRequest): Promise<Pick<StepRequest, 'cpu'>> {
  if (line.task === undefined) {
    return {};
  }
  let { priority } = line;
  try {
    priority = (await requests.current(line)).priority;
  } catch (error) {
    if (!isTransientFileError(error)) {
      throw error;
    }
  }
  return priority === BLOCKER_PRIORITY_ID ? { cpu: 'normal' } : {};
}

/**
 * What the step's start is checked against: the queue cutoff, the host's pipeline freezes on its kind, and for a step
 * that runs a configured ship tool, that its checkout still holds the code pinned when the step was queued.
 */
interface StartGate {
  readonly cutoffUtc: string | undefined;
  readonly pipelineFreezes: string;
  readonly kind: StepKind;
  readonly zone: TimeZone;
  readonly shipTool: ShipToolGate | undefined;
}

/** The start check of a step that runs the configured ship tool `tool`, one read at a time; none for any other step. */
interface ShipToolGate {
  readonly tool: string;
  /** The check before the step waits, which for a parked step neither asks the remote nor moves the checkout (T8324). */
  readonly beforeWait: ShipToolRead;
  /** The check at the step's turn. */
  readonly read: ShipToolRead;
}

/**
 * Why the step may not start now by the clock: the queue cutoff, or a pipeline freeze on its kind. A step `inLine`
 * already (a detached run, parked before the cutoff) is not refused for the cutoff: the line holds it through it (T2896).
 */
async function clockRefusal(runtime: CliRuntime, gate: StartGate, inLine: boolean): Promise<string | undefined> {
  const now = runtime.clock.now();
  const cutoff = inLine ? undefined : queueCutoffReason(now, gate.cutoffUtc, gate.zone);
  return cutoff ?? pipelineFrozenRefusal(await runtime.files.read(gate.pipelineFreezes), gate.pipelineFreezes, now, [gate.kind], gate.zone, (pid) => runtime.sessionProcesses.alive(pid));
}

/**
 * Why a step that holds no lock may not start now (the queue cutoff unless it is `inLine`, a pipeline freeze on its
 * kind, a moved ship tool), or undefined when it may; a ship tool's checkout git does not answer is read again after a
 * wait (T3368).
 */
async function startRefusal(runtime: CliRuntime, gate: StartGate, inLine: boolean): Promise<string | undefined> {
  return (await clockRefusal(runtime, gate, inLine)) ?? (gate.shipTool === undefined ? undefined : await shipToolStartRefusal(gate.shipTool.beforeWait, gate.shipTool.tool, runtime.sleep));
}

/** The host lock a step took and why it may not start under it (undefined: it runs); or the lock not taken, as `take` ended. */
type Start =
  | { readonly kind: 'took'; readonly taking: Extract<Taking, { readonly kind: 'taken' }>; readonly refusal: string | undefined }
  | { readonly kind: 'missed'; readonly taking: Exclude<Taking, { readonly kind: 'taken' }> | undefined }
  | { readonly kind: 'unread'; readonly refusal: string };

/**
 * Takes the host lock for a step (`take`, which joins the line at the step's first arrival each time) and checks its
 * start under it. A ship tool's checkout is read one read at a time under the lock (T4663): when git does not answer, the lock is
 * let go before the wait of SHIP_TOOL_REREAD_MS, so every other step runs meanwhile instead of waiting on a git that
 * does not answer, and the step takes it again in its old place for the next read; after SHIP_TOOL_READS reads it is
 * refused, holding nothing.
 */
async function takeToStart(runtime: CliRuntime, gate: StartGate, lock: Pick<HostLock, 'release'>, take: () => Promise<Taking | undefined>, say: Say): Promise<Start> {
  for (let reads = 1; ; reads += 1) {
    const taking = await take();
    if (taking?.kind !== 'taken') {
      return { kind: 'missed', taking };
    }
    // The cutoff began between the step's turn and now: it took its turn just before, or waited for shares to end.
    const refusal = await clockRefusal(runtime, gate, false);
    if (refusal !== undefined || gate.shipTool === undefined) {
      return { kind: 'took', taking, refusal };
    }
    const answer = gate.shipTool.read();
    if (answer.ok) {
      return { kind: 'took', taking, refusal: answer.value };
    }
    await lock.release(taking.lock);
    if (reads >= SHIP_TOOL_READS) {
      return { kind: 'unread', refusal: unreadShipToolText(gate.shipTool.tool, answer.reason, reads) };
    }
    say(`git gave no answer reading the ship tool's checkout (${answer.reason}): the host lock is let go, and the step reads it again in ${SHIP_TOOL_REREAD_MS / 1000} s in its place in line`);
    await runtime.sleep(SHIP_TOOL_REREAD_MS);
  }
}

/**
 * The start check of a step that runs a configured ship tool (T3223): pinned as this run of queue begins, the --detach
 * call, its detached run and a hand-over's run each, so a tool whose checkout is not main's current code is refused
 * before it waits, and one whose checkout moved while it waited is refused at its start. Nothing is taken from the
 * arguments, so no flag can loosen it; a step that runs no ship tool has no check. A run whose kind does not fit it,
 * a merge that would not take the ship slot or a run without --merge that would (T3414), is refused before it waits.
 * A `parked` step (a detached run: adopted by a new dispatcher, or chained after another run) is not refused for a clean
 * checkout main has moved past since it was queued (T8324): it is caught up at the step's turn, never before the wait,
 * where each waiting run would ask the remote and move the checkout under a ship that runs from it.
 */
function shipToolCheckOf(runtime: CliRuntime, kit: Kit, config: KitConfig, words: readonly string[], kind: StepKind, parked: boolean): ShipToolGate | undefined {
  const tool = shipToolOfWords(kit, config, words, runtime.cwd);
  if (tool === undefined) {
    return undefined;
  }
  const misfit = shipKindRefusal(kit, config, words, runtime.cwd, kind);
  if (misfit !== undefined) {
    return refusedShipTool(tool, misfit);
  }
  const pin = shipToolPinOf(runtime.mergeGit, kit, config, tool, parked);
  // A stale tool's refusal comes from the gate (`refuseUnstartable`), so a detached run refused before it waits still tells its session.
  if ('refused' in pin) {
    return refusedShipTool(tool, pin.refused);
  }
  const read = shipToolStartRead(runtime.mergeGit, kit, config, pin);
  return { tool, beforeWait: parked ? () => ({ ok: true, value: undefined }) : read, read };
}

/** The check of a step refused for `reason` whenever it is read. */
function refusedShipTool(tool: string, reason: string): ShipToolGate {
  const read: ShipToolRead = () => ({ ok: true, value: reason });
  return { tool, beforeWait: read, read };
}

/**
 * Refuses a ship tool's merge queued from a tab that is not bound to the merging session alone (T8093): the merge
 * refuses it itself (`tabCallerOf`), but only at its turn, after the whole wait in line. The session is the one the
 * merge reads, `$TEAMRIG_SESSION`, else the step's. Where the host tells no tab the merge alone answers.
 */
async function refuseUnboundMerge(runtime: CliRuntime, kit: Kit, config: KitConfig, words: readonly string[], session: string): Promise<void> {
  const { sessionId } = identityOf(runtime);
  if (sessionId !== undefined && shipToolMerges(kit, config, words, runtime.cwd) === true) {
    await tabCallerOf(runtime, kit.paths.team, sessionId, envSession(runtime) ?? session);
  }
}

async function refuseUnstartable(runtime: CliRuntime, gate: StartGate, inLine: boolean): Promise<void> {
  const reason = await startRefusal(runtime, gate, inLine);
  if (reason !== undefined) {
    throw new RefusedError(reason);
  }
}

/** A step that waits on the tasks it follows, as its alert names it. */
interface FollowWait {
  readonly session: string;
  readonly what: string;
  readonly reason: string;
  readonly waitedMs: number;
}

/**
 * Tells the lead once that a step has waited `delivery.queue.afterAlertMinutes` on the tasks it follows (T3461): it
 * waits on, as no time refuses it, so a task that never lands is seen by someone who can act on it.
 */
async function alertFollowWait(runtime: CliRuntime, context: { readonly kit: Kit; readonly config: KitConfig; readonly say: Say }, wait: FollowWait): Promise<void> {
  const { kit, config, say } = context;
  const lead = config.roles.lead;
  const waited = minutesText(Math.round(wait.waitedMs / MINUTE_MS));
  const text = `${wait.session}'s queued ${wait.what} has waited ${waited} on the tasks it follows (${wait.reason}); it waits on, holding no place in line; teamrig withdraw --session ${wait.session} --what "${wait.what}" stops it`;
  say(`told ${lead}: it has waited ${waited} on the tasks it follows`);
  const problem = await postUrgentLine(runtime, kit, config, { to: lead, from: wait.session, text });
  if (problem !== undefined) {
    say(`its alert was not posted to ${lead}'s inbox: ${problem}`);
  }
}

/** Refuses a step that waited and did not run, after its refusal record (`recordRefusal`), with the reason it records. */
async function refuseWaited(runtime: CliRuntime, ledger: string, waits: WaitLog, mark: RefusalMark): Promise<never> {
  const reason = await recordRefusal(runtime, ledger, waits, mark);
  throw mark.outcome === 'withdrawn' ? new WithdrawnError(reason) : new RefusedError(reason);
}

/**
 * `--exclusive`: the step takes the whole host (the lock file), waiting for every step sharing it, where a heavy step
 * would share the host under `pipeline` admission. A step that moves a main branch (`takesShipSlot`: a merge, a ship,
 * a deploy) takes it whole without the flag, as `teamrig merge` does: its gate run beside another heavy step timed out
 * under the load and was killed at its limit, re-running each time (T7013). A push does too, as it runs the pre-push
 * gate (`takesWholeHost`, T7115), but `--small` keeps it shared: a repository with no heavy hook pushes in seconds. A
 * small step shares by definition, so it refuses `--exclusive`, and a step that moves a main branch refuses `--small`.
 */
function exclusiveOf(args: ParsedArgs, small: boolean, kind: StepKind): boolean {
  const asked = args.switches.has('exclusive');
  if (asked && small) {
    throw new UsageError('--exclusive takes the whole host and --small shares it: give one of them');
  }
  if (takesShipSlot(kind) && small) {
    throw new UsageError(`a --kind ${kind} step moves a main branch, so it takes the whole host and --small shares it: queue it without --small`);
  }
  return asked || (!small && takesWholeHost(kind));
}

/** What a `--light` step says as it starts, once. */
export const LIGHT_TEXT = 'runs holding no host share (--light): its command takes the whole host back with teamrig step-back before local work';

/**
 * `--light`: the step is admitted holding nothing, as if it had stepped away at its start (`teamrig step-away`), so a
 * merge whose head is ready waits on its remote checks without holding the host for its CI wait or waiting in the line for it
 * (T7350). Its command must run `teamrig step-back` before any local work, which takes the whole host in its turn, and
 * `teamrig step-away` after it. It takes no share, so it refuses the switches that size one, and the pre-push gate,
 * which runs no step-back.
 */
function lightOf(args: ParsedArgs): boolean {
  if (!args.switches.has('light')) {
    return false;
  }
  for (const other of ['small', 'exclusive', 'pre-push']) {
    if (args.switches.has(other)) {
      throw new UsageError(`--light runs holding nothing until its command steps back, and --${other} sizes what it holds from its start: give one of them`);
    }
  }
  return true;
}

/**
 * What the step asks of the host (`stepNeedOf`): its need learned from its own past runs in the ledger, or its
 * `--memory-mb`, else the config's default, so a step known to need more waits for that much room. A small step's
 * default is scaled to the host (`smallReserveOf`), so a small host runs it; a learned or declared need never is.
 */
async function needOf(runtime: CliRuntime, ledger: string, ask: NeedAsk, config: QueueConfig): Promise<StepNeed> {
  const defaults = { smallReserveMb: smallReserveOf(config.smallReserveMb, runtime.memory.totalMb()), heavyReserveMb: config.heavyReserveMb };
  return stepNeedOf(parseLedger((await runtime.files.read(ledger)) ?? ''), ask, defaults);
}

/**
 * The line a step holding `reserveMb` prints when it shares the host: the other steps of its own kind (small or heavy)
 * sharing it, then those of the other kind when any do.
 */
function sharingText(reserveMb: number, taking: Extract<Taking, { kind: 'taken' }>): string | undefined {
  const { sharing } = taking;
  if (sharing === undefined) {
    return undefined;
  }
  const heavy = sharing.others.filter(isHeavyShare).length;
  const small = sharing.others.length - heavy;
  const counts = sharing.heavy
    ? [stepCount(heavy, 'other heavy'), ...(small === 0 ? [] : [stepCount(small, 'small')])]
    : [stepCount(small, 'other small'), ...(heavy === 0 ? [] : [stepCount(heavy, 'heavy')])];
  const free = sharing.freeMb === undefined ? '' : `${sharing.freeMb} MB free, `;
  return `sharing the host${sharing.heavy ? ' as a heavy step' : ''}: ${reserveMb} MB held for it (${free}${counts.join(', ')})`;
}

/** `<count> <kind> step`, or `steps`. */
function stepCount(count: number, kind: string): string {
  return `${count} ${kind} step${count === 1 ? '' : 's'}`;
}

/** How a step's run ended: its exit code, and its last line (DONE, FAILED, TIMED OUT or STOPPED). */
interface Ended {
  readonly code: ExitCode;
  readonly last: string;
}

/** How a step's run ended, and the signal to this process that stopped it, if one did. */
interface StoppableEnd {
  readonly end: StepEnd;
  readonly signal: NodeJS.Signals | undefined;
}

/**
 * Runs a step that stops, with its whole tree, once a process that started this one ended or this process is told to
 * end: the step has a process group of its own, so a signal to this process's group never reaches it.
 */
async function runStoppable(runtime: CliRuntime, watching: StarterWatching, run: (stop: AbortSignal) => Promise<StepEnd>): Promise<StoppableEnd> {
  const onSignal = stopOnSignal(runtime.signals, runtime.platform);
  try {
    const end = await run(AbortSignal.any([watching.stop, onSignal.stop]));
    return { end, signal: onSignal.signal() };
  } finally {
    onSignal.close();
  }
}

/** How the run ended, with the exit code the ledger recorded, said first when it was killed. */
function endedOf(say: Say, { end, signal }: StoppableEnd, maxRunMinutes: number, watching: StarterWatching): Ended {
  switch (end.kind) {
    case 'stopped':
      say(`${signal === undefined ? `its launching shell ended (${endedText(watching)})` : `this run got ${signal}`}: killed its process tree`);
      return { code: EXIT.failed, last: `STOPPED killed, recorded as exit ${STOPPED_EXIT}; ${rerunAdvice('partway')}` };
    case 'timedOut':
      say(`timed out after ${minutesText(maxRunMinutes)}: killed its process tree`);
      return { code: EXIT.failed, last: `TIMED OUT killed, recorded as exit ${TIMED_OUT_EXIT}` };
    case 'signal':
      return { code: EXIT.failed, last: `FAILED stopped by ${end.signal}, recorded as exit ${exitCodeOf(end)}` };
    case 'exited':
      return end.code === 0 ? { code: EXIT.ok, last: 'DONE exit 0' } : { code: EXIT.failed, last: `FAILED exit ${end.code}` };
  }
}

/** Prints the run's last line and tells its reporting (a detached run's session); its exit code. */
async function report(runtime: CliRuntime, say: Say, end: StoppableEnd, step: Step): Promise<ExitCode> {
  const ended = endedOf(say, end, step.maxRunMinutes, step.watching);
  runtime.out.stdout(ended.last);
  await step.reporting.ended(ended.last);
  return ended.code;
}

/**
 * The tree the step runs on, read as it starts, for its ledger record (#708). A detached run's log began with the tree
 * it was started on; one changed while it waited is said, so the log names the head that ran.
 */
function runTree(runtime: CliRuntime, say: Say, folder: string, startTree: RunTree | undefined): RunTree {
  const tree = runtime.trees.ranIn(folder);
  if (startTree !== undefined && treeText(tree) !== treeText(startTree)) {
    say(`the tree changed while it waited; it runs on ${treeText(tree)}`);
  }
  return tree;
}

/**
 * `--detach`: checks a step needs its result at once refuse. A pre-push hook's checks decide its push; a step under a
 * live host lock is part of its parent step, which waits for it, and `--detached-run` is the run `--detach` starts.
 */
function refuseDetachUsage(args: ParsedArgs): void {
  if (args.switches.has('pre-push')) {
    throw new UsageError('--detach returns before the step runs and --pre-push decides a push by its result: give one of them');
  }
  if (args.flags.has('detached-run')) {
    throw new UsageError('--detached-run is set by --detach: give only --detach');
  }
}

/**
 * `--quiet`: a detached step leaves its session nothing but one line, with no wake, when it does not pass. It goes with
 * `--detach` (or the `--detached-run` that one starts): any other step prints its end to the shell that waits for it.
 */
function quietOf(args: ParsedArgs): boolean {
  const quiet = args.switches.has('quiet');
  if (quiet && !args.switches.has('detach') && !args.flags.has('detached-run')) {
    throw new UsageError('--quiet drops the lines of a detached step: give it with --detach');
  }
  return quiet;
}

/**
 * The detached run's arguments: this command's flags and switches less `--detach`, its session resolved, its id added,
 * and for a hand-over the time its step first joined the line.
 */
function detachedArgsOf(args: ParsedArgs, words: readonly string[], session: string, id: string, arrivedAt: number | undefined): string[] {
  const flags = [...args.flags].filter(([name]) => name !== 'session').flatMap(([name, value]) => [`--${name}`, value]);
  const switches = [...args.switches].filter((name) => name !== 'detach').map((name) => `--${name}`);
  const arrival = arrivedAt === undefined ? [] : ['--arrived-at', String(arrivedAt)];
  return ['queue', '--detached-run', id, '--session', session, ...arrival, ...flags, ...switches, '--', ...words];
}

/** A queued step to start detached: its id, session, label and command, and for a hand-over when it joined the line. */
interface DetachedStart {
  readonly id: string;
  readonly session: string;
  readonly what: string;
  readonly words: readonly string[];
  readonly arrivedAt?: number;
  /** The run of its session it waits for (`--after-run`). */
  readonly after?: string;
}

/** Parks the queued step `run` as a `queue --detached-run` of this command's flags (`startDetached`). */
function startQueueDetached(runtime: CliRuntime, places: DetachedPlaces, args: ParsedArgs, run: DetachedStart): Promise<ExitCode> {
  const { id, session, what, words, arrivedAt, after } = run;
  const argv = detachedArgsOf(args, words, session, id, arrivedAt);
  return startDetached(runtime, places, { id, session, what, argv, quiet: quietOf(args), ...(after === undefined ? {} : { after }) });
}

/**
 * What a parked step may run: a detached `queue`, and a detached `merge`, loaded only when one is parked, as a
 * dispatcher that runs no merge needs none of its code.
 */
const DETACHED_RUNNERS: DetachedRunners = {
  queue: { flags: QUEUE_FLAGS, switches: QUEUE_SWITCHES, run: (args, runtime) => queue(args, runtime) },
  merge: { flags: MERGE_FLAGS, switches: MERGE_SWITCHES, run: async (args, runtime) => (await import('./merge.ts')).merge(args, runtime) },
};

/**
 * `queue --dispatch`: runs as the host's dispatcher of the team's detached folder; `queue --detach` and
 * `merge --detach` start it. It takes no other flag or command: what it runs comes from the parked steps.
 */
async function dispatchParked(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  if (args.flags.size > 0 || args.switches.size > 1 || args.rest.length > 0 || args.positionals.length > 0) {
    throw new UsageError('--dispatch is started by --detach and runs the parked steps: give it alone');
  }
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  return dispatch(runtime, detachedDirOf(config.delivery, kit.paths), DETACHED_RUNNERS, teamLineSampler(runtime, kit, config), teamLineLeaver(runtime, kit, config));
}

/**
 * The step's session: `--session`, else `$TEAMRIG_SESSION`, else the parent step's (a git hook's checks under
 * `queue -- git commit` or a merge's push), else the session this Claude Code tab is bound to, so a hook
 * that wraps its checks in `queue` needs no session of its own.
 */
async function sessionOf(args: ParsedArgs, runtime: CliRuntime, kit: Kit, roster: Roster, parent: HostLockInfo | undefined): Promise<string> {
  const named = args.flags.get('session') ?? envSession(runtime);
  if (named !== undefined) {
    return sessionIdOf(roster, sessionRef('--session', named));
  }
  const found = parent?.session ?? (await markedSessionOf(runtime, kit, roster, identityOf(runtime).sessionId ?? null));
  if (found === undefined) {
    throw new UsageError(`--session (or $${ENV.session}) is required outside a tab bound to a session`);
  }
  return found;
}

/**
 * A step started by a step that holds the host lock runs at once under that lock: it is part of its parent, whose
 * cutoff check and ledger record cover it, and waiting for the lock would wait on its own parent. It keeps its
 * parent's CPU priority, so the checks of a blocker's push run at normal as the push does (T7966). `parent` is its
 * holder as `holderText` writes it.
 */
async function runUnderParent(runtime: CliRuntime, say: Say, parent: string, step: Step): Promise<ExitCode> {
  const { what, words, watching, env } = step;
  const maxRunMinutes = nestedRunMinutes(step.maxRunMinutes, env, runtime.cpu.cores());
  say(`${STEP_RUNNING}${what} under the host lock of ${parent} (killed after ${minutesText(maxRunMinutes)})`);
  await step.reporting.started();
  const end = await runStoppable(runtime, watching, (stop) => runtime.steps.run({ command: commandLine(words, runtime.platform), cwd: runtime.cwd, env, timeoutMs: maxRunMinutes * MINUTE_MS, stop, cpu: 'inherited' }));
  return report(runtime, say, end, { ...step, maxRunMinutes });
}

/**
 * Whether a step whose launching shell ended while it waited for the lock goes on as a detached run (T2304): only while
 * the tab's Claude Code runs, so its low-memory reaper or the Bash tool's time limit ended the shell alone and the
 * session still wants the result; never a git hook's step (its git command took the shell's end as the hook's) or a
 * pre-push hook's checks, whose push is gone.
 */
function handsOver(watching: StarterWatching, prePush: boolean): boolean {
  return !prePush && watching.tabAlive() && !startedByGit(watching.starters);
}

/** A hand-over's end: the detached run started, or why it did not. */
type HandOver = { readonly kind: 'handed' } | { readonly kind: 'failed'; readonly why: string };

/** What a hand-over reads: the team, its config, the step's log line, the command as given and the starter that ended. */
interface HandOverContext {
  readonly kit: Kit;
  readonly config: KitConfig;
  readonly say: Say;
  readonly args: ParsedArgs;
  readonly ended: string;
}

/**
 * Hands a step whose launching shell ended over to a detached run that joins the line at the step's first arrival,
 * then posts the session an urgent line: its Bash tool saw the step die, and running it again would queue it twice.
 */
async function handOver(runtime: CliRuntime, context: HandOverContext, run: Omit<DetachedStart, 'id'> & { readonly arrivedAt: number }): Promise<HandOver> {
  const { kit, config, say, args, ended } = context;
  const { session, what } = run;
  const id = detachedIdOf(runtime.clock.now(), runtime.pid);
  const places = detachedPlacesOf(kit, config, id);
  const { log } = places;
  try {
    await startQueueDetached(runtime, places, args, { ...run, id });
  } catch (error) {
    return { kind: 'failed', why: errorMessage(error) };
  }
  say(`its launching shell ended (${ended}) while it waited: detached run ${id} keeps its place in line`);
  const text = `queue ${id} kept ${what}'s place in line: its launching shell ended (${ended}) while it waited, so it runs on detached; do not run it again; log ${log}; teamrig withdraw --session ${session} --what "${what}" stops it`;
  const problem = await postUrgentLine(runtime, kit, config, { to: session, from: session, text });
  if (problem !== undefined) {
    say(`its hand-over line was not posted to ${session}'s inbox: ${problem}`);
  }
  return { kind: 'handed' };
}

/** `--pre-push`: the checks' command line and the tree they start on, so their pass is reused or recorded. */
interface PrePush {
  readonly command: string;
  readonly before: CheckedTree;
}

/**
 * True, having said so and printed DONE, when these checks already passed on this clean tree, so a push declined after
 * a long wait for the lock goes at once the next time: even from the queue cutoff on, since it runs nothing.
 */
async function reusedPass(runtime: CliRuntime, say: Say, prePush: PrePush, zone: TimeZone): Promise<boolean> {
  if (prePush.before.kind !== 'clean') {
    return false;
  }
  const pass = await passOf(runtime.files, prePush.before, prePush.command, runtime.clock.now());
  if (pass === undefined) {
    return false;
  }
  say(`${pass.what} passed on this tree (${pass.commit.slice(0, 7)}) at ${zone.minute(new Date(pass.passedAt))}: not run again`);
  runtime.out.stdout('DONE exit 0');
  return true;
}

/** The tree a pass is recorded for: clean before and after the checks, and the same; undefined otherwise. */
function passedTree(before: CheckedTree, after: CheckedTree): CleanTree | undefined {
  return before.kind === 'clean' && after.kind === 'clean' && after.tree === before.tree ? after : undefined;
}

/** Why checks that passed got no pass recorded. */
function noPassText(before: CheckedTree, after: CheckedTree): string {
  if (before.kind === 'none' || after.kind === 'none') {
    return 'this folder has no git commit to record it for';
  }
  return before.kind === 'changed' || after.kind === 'changed' ? 'the tree has uncommitted changes' : 'the tree changed while they ran';
}

/**
 * After a pre-push hook's checks: records their pass when they passed on a tree that stayed clean and the same, then
 * declines the push when they waited for the lock past PRE_PUSH_MAX_WAIT_MS, as its connection may have closed by now;
 * the next push of the tree reuses the pass.
 */
async function afterPrePush(runtime: CliRuntime, prePush: PrePush, what: string, code: ExitCode, waitedMs: number): Promise<ExitCode> {
  if (code !== EXIT.ok) {
    return code;
  }
  const after = runtime.trees.checked(runtime.cwd);
  const passed = passedTree(prePush.before, after);
  if (passed !== undefined) {
    await recordPass(runtime.files, passed, prePush.command, what, runtime.clock.now());
  }
  if (waitedMs <= PRE_PUSH_MAX_WAIT_MS) {
    return code;
  }
  const next = passed === undefined ? `no pass was recorded, as ${noPassText(prePush.before, after)}: commit, then push again` : 'push again: it reuses this pass';
  throw new RefusedError(`push declined: its checks waited ${minutesText(Math.round(waitedMs / MINUTE_MS))} for the host lock, long enough for its connection to close; ${next}`);
}

/**
 * One queued step as asked: its label, its command's words, its time limit, the watch on the shell that started it and
 * who else hears of it.
 */
interface Step {
  readonly what: string;
  readonly words: readonly string[];
  readonly maxRunMinutes: number;
  readonly watching: StarterWatching;
  readonly reporting: Reporting;
  /** The caller's environment without the credential variables `delivery.passEnv` does not name (core/child-env.ts). */
  readonly env: Env;
}

/** The kinds of step that load the folder's installed packages, so a stale install fails them (T7046). */
const INSTALL_KINDS: ReadonlySet<StepKind> = new Set<StepKind>(['build', 'test', 'lint', 'push']);

/**
 * Refuses a step of INSTALL_KINDS whose folder's install lacks a package its package-lock.json names, before it waits
 * for the lock: it would fail on the module it cannot find, which reads as a fault of the change (linked-install.ts).
 * An install holding another version only warns.
 */
async function refuseStaleInstall(runtime: CliRuntime, kind: StepKind, folder: string, say: (text: string) => void): Promise<void> {
  if (!INSTALL_KINDS.has(kind)) {
    return;
  }
  const check = await linkedInstallCheck(runtime.files, folder, runtime.platform);
  if (check.warning !== undefined) {
    say(check.warning);
  }
  if (check.refusal !== undefined) {
    throw new RefusedError(check.refusal);
  }
}

/**
 * `teamrig queue --what <label> -- <command ...>`: runs one queued step (a build, a test run, a database script)
 * under the host lock, so the host's queued steps run one at a time. A new step is refused from
 * `delivery.schedule.queueCutoffUtc` to midnight UTC; one already in line then (waiting, or a detached run parked
 * before it) is held in its place until midnight UTC and takes its turn after (T2896), and one that took its turn just
 * as the cutoff began is refused. Refused too once its line for the lock has not moved for
 * `delivery.queue.waitMinutes` with no step running, the cutoff's hold not counted. The step is killed with every process it started after `maxRunMinutes`
 * (`--max-minutes`), the time its share is set aside (`teamrig step-away`) not counted, and its start and end go to the delivery ledger, with when it began to wait and, sampled
 * every `memorySampleSeconds`, the most its process tree held and the least free memory the host had. Its processes
 * get `$TEAMRIG_HOST_LOCK`, so a `queue` among them (a git hook's checks) runs at once under this lock. Every step
 * waits in its turn until the host's free memory leaves `memoryFloorMb` besides the MB held for it and for the small
 * steps sharing the host (`hostLockOf`'s memory gate): its need learned from its past runs or declared with
 * `--memory-mb` (`needOf`), at least `heavyReserveMb` for a heavy step. With `--small` (a spec run, a lint) the step
 * shares the host with other small steps, holding its need or `smallReserveMb`, in a line of its own under `pipeline`
 * (never behind a heavy step) and at most `maxSmallParallel` at once; a heavy step shares it too under
 * `pipeline` admission, at most `maxHeavyParallel` at once and joining another only while `heavyIdleCpuPct` of the
 * host's CPU is idle (`hostLockOf`'s CPU gate, which holds any other step a bounded time on a host with next to none idle), and takes the lock, waiting for every share to end, under
 * `serial` or with `--exclusive`. A small step is killed after `smallMaxRunMinutes` instead, and its `--max-minutes`
 * goes no higher. Once the shell that started it ends (Claude Code's
 * reaper ends a Bash tool's shell alone), it kills a running step, records exit 129 and frees the lock; a waiting step
 * goes on as a detached run that keeps its place in line while the tab's Claude Code runs (`handsOver`), else stops. With `--pre-push` (a git pre-push hook's checks) it reuses their fresh pass on a clean tree, records
 * one when they pass, and declines a push whose checks waited past PRE_PUSH_MAX_WAIT_MS for the lock (push-pass.ts).
 * A check its repository's CI repeats is refused before the line unless `--local-why` says why it runs here (ci-repeat-check.ts).
 * Exit 0 when the command passed, 1 when it failed, was killed or was stopped, 2 refused.
 */
export async function queue(given: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  if (given.switches.has(DISPATCH_SWITCH)) {
    return dispatchParked(given, runtime);
  }
  if (given.switches.has('json')) {
    return await queueJson(given, runtime);
  }
  const args = withLocalWhy(given, runtime.env);
  const why = localWhyOf(args);
  const words = shellWordsOf(args, runtime.platform);
  const what = requiredFlag(args.flags, 'what');
  const request = requestOf(args, words, what);
  const declaredMb = declaredMbOf(args);
  const afterFlag = afterFlagOf(args.flags.get('after'));
  const afterRun = afterRunOf(args);
  const quiet = quietOf(args);
  const detach = args.switches.has('detach');
  if (detach) {
    refuseDetachUsage(args);
  }
  const detachedId = detachedRunIdOf(args);
  const claimed = claimedOf(args);
  // A detached run's log starts with the tree it was started on (#708): the log is what a reviewer is shown.
  // The folder the line moves into (`cd /d <worktree> && ...`) holds the tree it tests, not the one it was queued from (T5550).
  const folder = stepFolderOf(words, runtime.cwd, runtime.platform);
  const startTree = detachedId === undefined ? undefined : runtime.trees.ranIn(folder);
  if (startTree !== undefined) {
    runtime.out.stdout(treeHeader(folder, startTree).trimEnd());
  }
  const firstArrival = arrivedAtOf(args, runtime.clock.now());
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  refuseSecretWhy(config, why);
  const { delivery } = config;
  const zone = teamZone(config, runtime);
  const say = logLineOf(runtime, zone);
  const small = args.switches.has('small');
  const light = lightOf(args);
  const exclusive = exclusiveOf(args, small, request.kind);
  const maxRunMinutes = maxRunMinutesOf(args, delivery.queue, small);
  const places = deliveryPlaces(delivery, kit.paths);
  const requests = teamRequestsOf(runtime.files, kit.paths, config.priorities, burstRushOf(runtime.files, kit.paths.bursts, runtime.clock));
  const lock = hostLockOf(runtime, places.hostLock, delivery.queue, config, lineAdmissionOf(runtime, kit, config), zone, requests);
  const parent = await parentLockOf(runtime, lock, say);
  const session = await sessionOf(args, runtime, kit, await rosterOf(runtime, kit, config), parent);
  const gate: StartGate = { cutoffUtc: delivery.schedule.queueCutoffUtc, pipelineFreezes: places.pipelineFreezes, kind: request.kind, zone, shipTool: shipToolCheckOf(runtime, kit, config, words, request.kind, detachedId !== undefined) };
  // A push's own checks run under its lock or as `--pre-push`, a parked run was let in when it was parked, and a ship
  // tool is the way to CI: none is a check run beside CI (T8429).
  if (parent === undefined && detachedId === undefined && !args.switches.has('pre-push') && gate.shipTool === undefined) {
    await refuseCiRepeat(runtime, kit, config, { session, what, words, folder, request }, why);
  }
  if (detachedId === undefined && parent === undefined) {
    await refuseUnboundMerge(runtime, kit, config, words, session);
  }
  if (detach) {
    if (parent !== undefined) {
      throw new UsageError('--detach under a live host lock: a step a queued step starts runs at once under its lock, and that step waits for its result; run it without --detach');
    }
    await refuseUnstartable(runtime, gate, false);
    await refuseStaleInstall(runtime, request.kind, folder, say);
    if (afterRun !== undefined) {
      await refuseUnknownRun(runtime.files, detachedDirOf(delivery, kit.paths), afterRun, session);
    }
    const id = detachedIdOf(runtime.clock.now(), runtime.pid);
    const start = { id, session, what, words };
    return await startQueueDetached(runtime, detachedPlacesOf(kit, config, id), args, afterRun === undefined ? start : { ...start, after: afterRun });
  }
  const reporting =
    detachedId === undefined
      ? UNREPORTED
      : await detachedReporting(runtime, kit, config, say, { command: 'queue', id: detachedId, session, what, log: detachedLogOf(delivery, kit.paths, detachedId), dir: detachedDirOf(delivery, kit.paths), claimed, arrivedAt: firstArrival, quiet });
  // The dispatcher started it once the run it follows ended; it runs only if that run passed (T7656).
  const notRun = afterRun === undefined || detachedId === undefined ? undefined : await afterRunRefusal(runtime.files, detachedDirOf(delivery, kit.paths), afterRun);
  if (notRun !== undefined) {
    say(`not run: ${notRun.reason}`);
    await reporting.notRun(notRun);
    return EXIT.failed;
  }
  const watching = detachedId === undefined ? await watchStarters(runtime, say) : unwatched();
  try {
    const hidden = await hiddenVariablesOf(runtime, config);
    const step: Step = { what, words, maxRunMinutes, watching, reporting, env: withoutLocalWhy(withoutCredentials(runtime.env, delivery.passEnv, hidden)) };
    const heldBack = heldBackCredentials(runtime.env, delivery.passEnv, hidden);
    if (heldBack.length > 0) {
      // Names only: a step that fails for want of one shows which, and delivery.passEnv is how its owner hands it on.
      say(`credentials held back from the step (delivery.passEnv passes one): ${heldBack.join(', ')}`);
    }
    const prePush: PrePush | undefined = args.switches.has('pre-push') ? { command: commandLine(words, runtime.platform), before: runtime.trees.checked(runtime.cwd) } : undefined;
    if (prePush !== undefined && (await reusedPass(runtime, say, prePush, zone))) {
      return EXIT.ok;
    }
    if (parent !== undefined) {
      const code = await runUnderParent(runtime, say, holderText({ kind: 'held', info: parent }, zone), step);
      return prePush === undefined ? code : await afterPrePush(runtime, prePush, what, code, 0);
    }
    // A detached run was let in line when it was parked (its --detach call met the cutoff then), so the cutoff holds it
    // in its place rather than refusing it; a step queued in the foreground is a new one.
    await refuseUnstartable(runtime, gate, detachedId !== undefined);
    // Checked again when a detached run takes its turn: its branch may have been rebased onto a new lock meanwhile.
    await refuseStaleInstall(runtime, request.kind, folder, say);
    // The register and the front are read only for a step that queues: a nested step or one refused at once records nothing.
    const shipped = withShipTask(request, () => shipTaskOfWords(runtime.mergeGit, kit, config, words, runtime.cwd));
    const line = withRepo(await requests.current(shipped), () => shipSlotRepoOf(runtime.mergeGit, kit, config, words, runtime.cwd, runtime.platform));
    // Only the ticket carries the class for now: the ledger's start and refusal records keep the fields their readers take.
    const owner: StepOwner = { session, ...processRequest(line.kind, line.task, line.priority), ...(detachedId === undefined ? {} : { run: detachedId }), ...(why === undefined ? {} : { localWhy: why }) };
    const waits = new WaitLog(runtime.clock, runtime.memory.freeMb());
    // A parked step is a file anyone can write: its words meet the session's Bash guards again before it waits (T4265).
    const guarded = detachedId === undefined ? undefined : await stepGuardRefusal(runtime, kit, words);
    if (guarded !== undefined) {
      await refuseAdopted(reporting);
      throw new RefusedError(await recordRefusalAlways(runtime, places.ledger, waits, { ...owner, what, outcome: 'refused', reason: `a teamrig guard refused its line: ${guarded}` }));
    }
    const need = await needOf(runtime, places.ledger, { session, what, kind: request.kind, small, ...(declaredMb === undefined ? {} : { declaredMb }) }, delivery.queue);
    const weight = light ? 'light' : small ? 'small' : 'heavy';
    const waiting = { light: 'waiting to start', small: 'waiting to share the host', heavy: 'waiting for the host lock' }[weight];
    const arrivedAt = firstArrival ?? runtime.clock.now();
    const stopped = async (): Promise<ExitCode> => {
      const ended = endedText(watching);
      const handed = handsOver(watching, prePush !== undefined) ? await handOver(runtime, { kit, config, say, args, ended }, { session, what, words, arrivedAt }) : undefined;
      if (handed?.kind === 'handed') {
        return EXIT.ok;
      }
      const notHanded = handed === undefined ? '' : `; its detached run did not start: ${handed.why}`;
      await recordRefusal(runtime, places.ledger, waits, { ...owner, what, outcome: 'stopped', reason: `its launching shell ended (${ended}) while it waited${notHanded}` });
      return stoppedWhileWaiting(runtime, say, watching);
    };
    // Before the line, so a step waiting on other tasks holds no place, memory or ship slot, and its wait is not the line's (T3461).
    const register = new JsonlEventLog(runtime.files, kit.paths.events);
    const own = line.task === undefined ? undefined : (await register.read()).state.tasks.get(line.task);
    const follows = followsOf(afterFlag, request.kind, own, delivery.queue.waitOnAfter);
    if (follows.length > 0) {
      const followed = await unlessStopped(
        watching.stop,
        waitForFollows(
          followWaitsOf(runtime, places.hostLock),
          runtime,
          { session, purpose: `heavy: ${what}`, follows, arrivedAt: new Date(arrivedAt).toISOString(), pollMs: delivery.wait.pollSeconds * 1_000, alertAfterMs: delivery.queue.afterAlertMinutes * MINUTE_MS, ...(detachedId === undefined ? {} : { run: detachedId }) },
          {
            look: followLookOf({ files: runtime.files, register, ledger: places.ledger, merges: places.merges, team: kit.paths.team }, line.task, follows),
            onWait: (told) => {
              waits.tell(told);
              say(told.text);
            },
            alert: (reason, waitedMs) => alertFollowWait(runtime, { kit, config, say }, { session, what, reason, waitedMs }),
            stop: watching.stop,
          },
        ),
      );
      if (followed === undefined) {
        return await stopped();
      }
      if (followed.kind !== 'go') {
        // A newer dispatcher that adopted it meanwhile (T7748) waits again and records how it ends.
        await refuseAdopted(reporting);
      }
      if (followed.kind === 'refused') {
        return await refuseWaited(runtime, places.ledger, waits, { ...owner, what, outcome: 'refused', reason: `${what} follows ${follows.join(', ')}: ${followed.reason}` });
      }
      if (followed.kind === 'withdrawn') {
        return await refuseWaited(runtime, places.ledger, waits, { ...owner, what, outcome: 'withdrawn', reason: `withdrawn while it waited on the tasks it follows (teamrig withdraw): ${what} did not run` });
      }
    }
    const take = (): Promise<Taking | undefined> =>
      unlessStopped(
        watching.stop,
        lock.acquire(
          session,
          // The purpose is what withdraw's list and other steps' wait lines show, so it names the step's real weight (#1511).
          `${weight}: ${what}`,
          delivery.queue.waitMinutes * MINUTE_MS,
          delivery.wait.pollSeconds * 1_000,
          (holder, ahead, arrivedAfter) => {
            const text = `${waiting}: ${waitText(holder, ahead, zone, arrivedAfter)}`;
            waits.tell({ cause: causeOfLockWait(holder), text });
            say(text);
          },
          { need, request: line, exclusive, ...(light ? { light } : {}), arrivedAt, maxRunMinutes, outlastRunning: true, ...(gate.cutoffUtc === undefined ? {} : { cutoffUtc: gate.cutoffUtc }), ...(detachedId === undefined ? {} : { run: detachedId }) },
          watching.stop,
        ),
      );
    const start = await takeToStart(runtime, gate, lock, take, say);
    if (start.kind !== 'took') {
      await refuseAdopted(reporting);
    }
    if (start.kind === 'unread') {
      return await refuseWaited(runtime, places.ledger, waits, { ...owner, what, outcome: 'refused', reason: start.refusal });
    }
    if (start.kind === 'missed') {
      const { taking } = start;
      if (taking === undefined) {
        return await stopped();
      }
      if (taking.kind === 'busy') {
        return await refuseWaited(runtime, places.ledger, waits, { ...owner, what, outcome: 'timedOut', reason: busyText(taking.holder, zone) });
      }
      return await refuseWaited(runtime, places.ledger, waits, { ...owner, what, outcome: 'withdrawn', reason: `withdrawn from the host lock's line (teamrig withdraw): ${what} did not run` });
    }
    const { taking } = start;
    const waited = waits.end();
    const waitedMs = runtime.clock.now() - waited.queuedAt;
    try {
      // Adopted by a newer dispatcher while it waited (T7748): it lets its turn go and its adopter runs the step.
      await refuseAdopted(reporting);
      if (start.refusal !== undefined) {
        return await refuseWaited(runtime, places.ledger, waits, { ...owner, what, outcome: 'refused', reason: start.refusal });
      }
      // The wait may have been long: what was checked before it is checked again, right before the step runs (T8427).
      if (waitedMs > 0) {
        await refuseStaleInstall(runtime, request.kind, folder, say);
        const nowGuarded = detachedId === undefined ? undefined : await stepGuardRefusalNow(runtime, kit, words);
        if (nowGuarded !== undefined) {
          return await refuseWaited(runtime, places.ledger, waits, { ...owner, what, outcome: 'refused', reason: `a teamrig guard refused its line: ${nowGuarded}` });
        }
      }
      const sharing = sharingText(need.reserveMb, taking);
      if (sharing !== undefined) {
        say(sharing);
      }
      if (light) {
        say(LIGHT_TEXT);
      }
      const cpu = await cpuOf(requests, line);
      const tree = runTree(runtime, say, folder, startTree);
      const limit = runLimitOf(maxRunMinutes, taking, runtime.clock.now());
      if (limit.mark.fitted !== undefined) {
        say(`few cores are idle: ${ENV.cpuWorkers}=${limit.mark.fitted.cpuWorkers} asks it to run that many processes at once`);
      }
      say(`${STEP_RUNNING}${what} (killed after ${minutesText(limit.minutes)})`);
      await reporting.started();
      // A merge that steps away while its checks run (teamrig step-away) holds nothing meanwhile: that time, and its wait
      // in line to take its share back, does not count against its limit (T4218).
      const awayMs = (): Promise<number> => lock.awayMs(taking.lock.id);
      const asked = { command: commandLine(words, runtime.platform), cwd: runtime.cwd, env: { ...underLock(step.env, taking.lock, taking.fit), [ENV.stepStatus]: lock.statusPathOf(taking.lock.id) }, timeoutMs: limit.minutes * MINUTE_MS, awayMs, ...cpu };
      const mark = { ...owner, id: taking.lock.id, what, ...waited, ...startIdleOf(taking), ...limit.mark, ...(taking.sharing === undefined || taking.sharing.heavy ? {} : { shared: true as const }), ranIn: treeFieldsOf(folder, tree) };
      const end = await runStoppable(runtime, watching, (stop) =>
        runRecorded(runtime, { places, delivery, opened: (start) => reporting.opened({ ledger: places.ledger, start }) }, { ...mark, request: { ...asked, stop } }),
      );
      const code = await report(runtime, say, end, { ...step, maxRunMinutes: limit.minutes });
      return prePush === undefined ? code : await afterPrePush(runtime, prePush, what, code, waitedMs);
    } finally {
      await lock.release(taking.lock);
    }
  } catch (error) {
    // A step refused, or a queue that broke, ends with no last line of its own; a detached run's session hears why.
    await reportError(reporting, error);
    throw error;
  } finally {
    watching.close();
  }
}
