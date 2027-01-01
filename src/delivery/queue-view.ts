import { isRecord, numberField, stringField, type JsonRecord } from '../core/guards.ts';
import type { TimeZone } from '../core/zone.ts';
import type { DetachedRunRecord } from './detached-runs.ts';
import { DIED_EXIT } from './detached-runs.ts';
import type { AwayShare, HostShare, LockState, PlacedWaiter, TicketRequest } from './host-lock.ts';
import type { LedgerRecord, QueuedStepRecord, RefusalOutcome, RefusalRecord } from './ledger.ts';
import { takesShipSlot } from './process-request.ts';
import { STOPPED_EXIT, TIMED_OUT_EXIT } from './steps.ts';
import { liveWaitText } from './wait-view.ts';

/**
 * The version of `teamrig queue --json` (docs/queue-json.md). It rises only on a renamed or removed field; a reader
 * ignores the fields it does not know, so an added one keeps it.
 */
export const QUEUE_VIEW_VERSION = 1;

/** How many ended steps `finished` shows, newest first. */
export const FINISHED_SHOWN = 20;

/** How many past runs of a kind an estimate reads, and how many it needs at least: fewer give none. */
export const ESTIMATE_RUNS = 20;
export const ESTIMATE_MIN_RUNS = 3;

/** The bytes of a finished run's log read for its last end line. */
export const LOG_TAIL_BYTES = 4_096;

/** One read of a pull request's checks, as a merge step last wrote it to its status file. */
export interface CheckView {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly url: string | null;
}

/** What a merge or ship step last read of its pull request: its status file's `merge` block. */
export interface MergeView {
  readonly pr: number | null;
  readonly url: string | null;
  readonly repo: string;
  readonly head: string | null;
  readonly checkedAt: string | null;
  readonly checks: readonly CheckView[];
  /** The step's own reading of the checks: `waiting`, `passed`, `failed` or `rerun`; null when it wrote none. */
  readonly verdict: string | null;
}

/** The fields every step in the view starts with. */
export interface ViewStep {
  /** The ledger and host lock ticket id. */
  readonly id: string;
  readonly session: string;
  /** The team the step was queued from, when its detached run is known. */
  readonly team: string | null;
  readonly task: string | null;
  readonly priority: number | null;
  /** Its kind of work (`build`, `test`, `merge`...); `other` for a step that names none. */
  readonly kind: string;
  readonly what: string;
  /** The detached run it runs in, which names its log; null for a step run in a tab. */
  readonly run: string | null;
  /** Its detached run's log, with forward slashes; null for a step run in a tab. */
  readonly log: string | null;
  readonly merge: MergeView | null;
}

export interface RunningView extends ViewStep {
  readonly startedAt: string;
  /** The step holds the host's one ship slot (a ship, merge or deploy on the host). */
  readonly holdsShipSlot: boolean;
  /** When its run limit kills it; null when the step did not say its limit (an older teamrig). */
  readonly limitAt: string | null;
  /** The median run time of the last passed steps of its kind; null with fewer than {@link ESTIMATE_MIN_RUNS}. */
  readonly estimateMs: number | null;
  /** `small` for a step sharing the host in the small lane (`--small`), else `heavy`. */
  readonly lane: 'heavy' | 'small';
  /** Its share is set aside while it waits on a remote service, such as a merge on its checks: it holds no slot then. */
  readonly aside: boolean;
}

export interface WaitingOnView {
  /** What it waits on, in kebab case: `line`, `lock`, `memory`, `ship-slot`, `heavy-cap`...; read it as an open string. */
  readonly reason: string;
  readonly text: string;
  readonly since: string;
}

export interface WaitingView extends ViewStep {
  /** Its place in the line, from 1. */
  readonly position: number;
  readonly arrivedAt: string;
  readonly waitingOn: WaitingOnView | null;
}

export interface FinishedView extends ViewStep {
  /** Null for a step that never ran: refused, withdrawn, or its wait ran out. */
  readonly startedAt: string | null;
  readonly endedAt: string;
  /** `passed`, `merged`, `failed`, `timed-out`, `killed`, `refused`, `withdrawn` or `stopped`; read it as an open string. */
  readonly outcome: string;
  readonly exitCode: number | null;
  /** One line: its log's last end line, or the refusal's reason. */
  readonly reason: string | null;
}

export interface QueueView {
  readonly version: typeof QUEUE_VIEW_VERSION;
  readonly at: string;
  readonly running: readonly RunningView[];
  readonly waiting: readonly WaitingView[];
  readonly finished: readonly FinishedView[];
}

/** What the view is built from, every part already read; a part that could not be read is empty. */
export interface QueueViewInput {
  /** When it is printed, in ms. */
  readonly at: number;
  readonly lock: LockState;
  readonly shares: readonly HostShare[];
  /** The shares set aside (`HostLock.asideShares`), each naming when it was set aside. */
  readonly aside: readonly AwayShare[];
  /** The line with each waiter's place (`HostLock.places`). */
  readonly line: readonly PlacedWaiter[];
  /** The team's clock, for the times in what a waiter waits on. */
  readonly zone: TimeZone;
  /** The detached runs still going, every team's. */
  readonly runs: readonly DetachedRunRecord[];
  /** The ledger's tail, in file order. */
  readonly ledger: readonly LedgerRecord[];
  /** The status file of each running step that wrote one, parsed, by its id. */
  readonly statuses: ReadonlyMap<string, unknown>;
  /** The last bytes of the logs of the finished steps' runs ({@link finishedRecordsOf}), by run id. */
  readonly logTails: ReadonlyMap<string, string>;
  /** The log of the detached run `run`. */
  logOf(run: string): string;
}

type Finished = QueuedStepRecord | RefusalRecord;

/** A step holding the host or waiting for it, as its share, lock file or ticket names it. */
type HeldStep = Pick<HostShare, 'id' | 'session' | 'pid' | 'purpose'> & { readonly request?: Pick<TicketRequest, 'kind' | 'task' | 'priority' | 'run'> | undefined };

/** A queued step's record as it now stands: its end record once it ended, else its start record. */
function latestById(ledger: readonly LedgerRecord[]): Map<string, QueuedStepRecord> {
  const latest = new Map<string, QueuedStepRecord>();
  for (const record of ledger) {
    if (record.type === 'heavy') {
      latest.set(record.id, record);
    }
  }
  return latest;
}

function endTime(record: Finished): string {
  return record.endedAt ?? '';
}

/** The ended steps `finished` shows: the newest {@link FINISHED_SHOWN} ended queued steps and refusals, newest first. */
export function finishedRecordsOf(ledger: readonly LedgerRecord[]): Finished[] {
  const ended: Finished[] = [...latestById(ledger).values()].filter((record) => record.endedAt !== null);
  const refused = ledger.filter((record): record is RefusalRecord => record.type === 'refusal');
  return [...ended, ...refused].sort((a, b) => endTime(b).localeCompare(endTime(a))).slice(0, FINISHED_SHOWN);
}

/** The median run time of the last passed steps of each kind, by kind; a kind with too few has none. */
function estimatesOf(ledger: readonly LedgerRecord[]): Map<string, number> {
  const times = new Map<string, number[]>();
  const passed = [...latestById(ledger).values()].filter((record) => record.exitCode === 0 && record.endedAt !== null);
  for (const record of passed.sort((a, b) => endTime(b).localeCompare(endTime(a)))) {
    const ms = Date.parse(endTime(record)) - Date.parse(record.startedAt);
    const kind = record.kind ?? 'other';
    const kindTimes = times.get(kind) ?? [];
    if (Number.isFinite(ms) && ms >= 0 && kindTimes.length < ESTIMATE_RUNS) {
      times.set(kind, [...kindTimes, ms]);
    }
  }
  const estimates = new Map<string, number>();
  for (const [kind, kindTimes] of times) {
    if (kindTimes.length >= ESTIMATE_MIN_RUNS) {
      const sorted = [...kindTimes].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      estimates.set(kind, sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2));
    }
  }
  return estimates;
}

function slashed(path: string): string {
  return path.replaceAll('\\', '/');
}

function nullableString(record: JsonRecord, key: string): string | null | undefined {
  return record[key] === null ? null : stringField(record, key);
}

function checkOf(value: unknown): CheckView | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const [name, status] = [stringField(value, 'name'), stringField(value, 'status')];
  const [conclusion, startedAt, completedAt, url] = [nullableString(value, 'conclusion'), nullableString(value, 'startedAt'), nullableString(value, 'completedAt'), nullableString(value, 'url')];
  if (name === undefined || status === undefined || conclusion === undefined || startedAt === undefined || completedAt === undefined) {
    return undefined;
  }
  return { name, status, conclusion, startedAt, completedAt, url: url ?? null };
}

/** The `merge` block of a step's status file, or null when it holds none this teamrig can read; a bad check is left out. */
export function mergeViewOf(status: unknown): MergeView | null {
  const merge = isRecord(status) ? status['merge'] : undefined;
  if (!isRecord(merge)) {
    return null;
  }
  const repo = stringField(merge, 'repo');
  const pr = merge['pr'] === null ? null : numberField(merge, 'pr');
  const [url, head, checkedAt, verdict] = [nullableString(merge, 'url'), nullableString(merge, 'head'), nullableString(merge, 'checkedAt'), nullableString(merge, 'verdict')];
  if (repo === undefined || pr === undefined || !Array.isArray(merge['checks'])) {
    return null;
  }
  const checks = merge['checks'].flatMap((check: unknown) => checkOf(check) ?? []);
  return { pr, url: url ?? null, repo, head: head ?? null, checkedAt: checkedAt ?? null, checks, verdict: verdict ?? null };
}

/** A wait cause in kebab case, as the view names it: `shipSlot` is `ship-slot`. */
export function waitReasonOf(cause: string): string {
  return cause.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** The step's label from its ticket's purpose, `heavy: <what>` or `small: <what>` (`teamrig queue`). */
function whatOfPurpose(purpose: string): string {
  const lane = ['heavy: ', 'small: '].find((prefix) => purpose.startsWith(prefix));
  return lane === undefined ? purpose : purpose.slice(lane.length);
}

/** The last end line (`DONE`, `FAILED`, `REFUSED`, `TIMED OUT`, `STOPPED`) of a log's tail. */
function endLineOf(tail: string): string | undefined {
  return tail
    .split(/\r?\n/)
    .reverse()
    .find((line) => /^(DONE|FAILED|REFUSED|TIMED OUT|STOPPED)\b/.test(line));
}

const REFUSAL_VIEW: Readonly<Record<RefusalOutcome, string>> = { timedOut: 'timed-out', withdrawn: 'withdrawn', stopped: 'stopped', refused: 'refused' };

function outcomeOf(record: QueuedStepRecord, tail: string | undefined): string {
  const code = record.exitCode;
  if (code === 0) {
    return record.kind === 'merge' ? 'merged' : 'passed';
  }
  if (code === TIMED_OUT_EXIT) {
    return 'timed-out';
  }
  // A run that died with no end of its own (a sweep wrote exit 1) left no end line in its log.
  if (code === STOPPED_EXIT || (code === DIED_EXIT && tail !== undefined && endLineOf(tail) === undefined)) {
    return 'killed';
  }
  return 'failed';
}

/** The run of each process that runs just one of `runs`, by pid: a dispatcher runs many under one pid, which then names none. */
function soleRunsByPid(runs: readonly DetachedRunRecord[]): Map<number, DetachedRunRecord> {
  const sole = new Map<number, DetachedRunRecord>();
  const shared = new Set<number>();
  for (const run of runs) {
    if (sole.has(run.pid)) {
      shared.add(run.pid);
    }
    sole.set(run.pid, run);
  }
  for (const pid of shared) {
    sole.delete(pid);
  }
  return sole;
}

/** Builds `teamrig queue --json`'s document from what was read; pure, so a part that could not be read only shows less. */
export function queueView(input: QueueViewInput): QueueView {
  const latest = latestById(input.ledger);
  const estimates = estimatesOf(input.ledger);
  const runOfPid = soleRunsByPid(input.runs);
  const runOfId = new Map(input.runs.map((run) => [run.id, run]));

  /**
   * The step's fields; `run` found by its ledger record, else by its ticket, else by the process that holds its ticket,
   * which names it only while that process runs a single detached run ({@link soleRunsByPid}). A step whose run none of
   * them names shows its own purpose, and no team, run or log.
   */
  function stepOf(held: HeldStep): { readonly step: ViewStep; readonly started: QueuedStepRecord | undefined } {
    const started = latest.get(held.id);
    const named = started?.run ?? held.request?.run;
    const run = named === undefined ? runOfPid.get(held.pid) : runOfId.get(named);
    const runId = named ?? run?.id;
    const step: ViewStep = {
      id: held.id,
      session: held.session,
      team: run?.team ?? null,
      task: held.request?.task ?? started?.task ?? null,
      priority: held.request?.priority ?? started?.priority ?? null,
      kind: held.request?.kind ?? started?.kind ?? 'other',
      what: started?.what ?? run?.what ?? whatOfPurpose(held.purpose),
      run: runId ?? null,
      log: run === undefined ? (runId === undefined ? null : slashed(input.logOf(runId))) : slashed(run.log),
      merge: mergeViewOf(input.statuses.get(held.id)),
    };
    return { step, started };
  }

  /**
   * The ms a step's run limit does not count: its time away before this share (`awayMs`), and for a share set aside the
   * time since (T4218), as `HostLock.awayMs` reads it.
   */
  function awayOf(share: AwayShare, aside: boolean): number {
    const since = aside && share.awayAt !== undefined ? Math.max(0, input.at - Date.parse(share.awayAt)) : 0;
    return (share.awayMs ?? 0) + (Number.isFinite(since) ? since : 0);
  }

  function runningOf(share: AwayShare, lane: 'heavy' | 'small', aside: boolean): RunningView {
    const { step, started } = stepOf(share);
    const startedAt = started?.startedAt ?? share.acquiredAt;
    // A step fitted to the idle cores runs longer than its share says, which was written before the look (T7734).
    const asked = share.request?.maxRunMinutes;
    const minutes = asked === undefined ? undefined : (started?.maxRunMinutes ?? asked);
    const limit = minutes === undefined ? Number.NaN : Date.parse(startedAt) + minutes * 60_000 + awayOf(share, aside);
    return {
      ...step,
      startedAt,
      holdsShipSlot: !aside && takesShipSlot(share.request?.kind ?? started?.kind),
      limitAt: Number.isFinite(limit) ? new Date(limit).toISOString() : null,
      estimateMs: estimates.get(step.kind) ?? null,
      lane,
      aside,
    };
  }

  const holder = input.lock.kind === 'held' ? [runningOf({ ...input.lock.info, reserveMb: 0 }, 'heavy', false)] : [];
  const shared = input.shares.map((share) => runningOf(share, share.heavy === true ? 'heavy' : 'small', false));
  const aside = input.aside.map((share) => runningOf(share, 'heavy', true));
  const running = [...holder, ...shared, ...aside].sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const waiting = input.line.map(({ waiter, ahead }, index): WaitingView => {
    const { step } = stepOf(waiter);
    const on = waiter.waitingOn;
    const waitingOn = on === undefined ? null : { reason: waitReasonOf(on.reason), text: liveWaitText(on, ahead, input, input.zone), since: on.since };
    return { ...step, merge: null, position: index + 1, arrivedAt: waiter.arrivedAt, waitingOn };
  });

  const finished = finishedRecordsOf(input.ledger).map((record): FinishedView => {
    const run = record.run === undefined ? undefined : runOfId.get(record.run);
    const log = record.run === undefined ? null : slashed(run?.log ?? input.logOf(record.run));
    const tail = record.run === undefined ? undefined : input.logTails.get(record.run);
    const step: ViewStep = { id: record.id, session: record.session, team: run?.team ?? null, task: record.task ?? null, priority: record.priority ?? null, kind: record.kind ?? 'other', what: record.what, run: record.run ?? null, log, merge: null };
    if (record.type === 'refusal') {
      return { ...step, startedAt: null, endedAt: record.endedAt, outcome: REFUSAL_VIEW[record.outcome], exitCode: null, reason: record.reason };
    }
    return { ...step, startedAt: record.startedAt, endedAt: endTime(record), outcome: outcomeOf(record, tail), exitCode: record.exitCode, reason: tail === undefined ? null : (endLineOf(tail) ?? null) };
  });

  return { version: QUEUE_VIEW_VERSION, at: new Date(input.at).toISOString(), running, waiting, finished };
}
