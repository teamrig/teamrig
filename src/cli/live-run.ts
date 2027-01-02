import { treeOf } from '../delivery/processes.ts';
import { KIT_NAME, type TeamPaths } from '../core/home.ts';
import { KIND_TAIL_BYTES, transcriptKindOf } from '../restore/transcript-kind.ts';
import { measureSessions, runningPlaces, type RunningPlace } from '../sessions/measure.ts';
import { sessionPlacesOf, type SessionPlacesRuntime } from './session-places.ts';
import { hostPidOf, SessionRecordStore, type SessionRecord } from '../sessions/record.ts';
import { processHostNameOf, recordHostNameOf, sessionCommandLinesOf, sessionProcessCheckOf, transcriptsIfKept } from './host.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import { hostSessionRunOf, type SessionProcessRuntime } from './session-process.ts';
import { launchedRunsOf, type LaunchedSession } from '../open/launched-runs.ts';
import { lineageOf, type ProcessInfo } from '../open/session-processes.ts';

/**
 * What telling a tab's own fork or background job takes: its transcript's end, the host's reader of it, the process
 * list, and the hosts' readers of a session's command line.
 */
type HandOffRuntime = Pick<CliRuntime, 'files' | 'sessionProcesses' | 'host' | 'shippedHosts' | 'env' | 'platform'>;

/**
 * Session `id` running now: where (`place`), and its start record when that record tells this run; undefined while
 * the run was found by its launcher alone, as the record then names another run's conversation (T7746).
 */
export interface RunningSession {
  readonly place: RunningPlace;
  readonly record: SessionRecord | undefined;
}

/**
 * Session `id`, of team `paths.team` whose sessions are `ids`, while it runs now (`sessionPlacesOf`: by its record, or
 * by its launcher's tab when its start hook wrote none); undefined when it runs in none. Every session's record
 * counts: a later one on the same process (a /clear that bound the tab to it) wins it. Refused when the host's
 * processes cannot be listed, since then nothing tells whether it runs.
 */
export async function runningSessionOf(runtime: SessionPlacesRuntime, paths: Pick<TeamPaths, 'sessions' | 'team'>, ids: readonly string[], id: string): Promise<RunningSession | undefined> {
  const found = await sessionPlacesOf(runtime, paths, ids);
  if (found === undefined) {
    throw new RefusedError(`${KIT_NAME} could not list the host's processes, so it cannot tell whether ${id} runs`);
  }
  const place = runningPlaces(found.places).find((running) => running.id === id);
  return place === undefined ? undefined : { place, record: place.found === 'record' ? found.records.get(id) : undefined };
}

/** The AI CLI process a session runs in now, and the processes within its tree, such as a headless run it started. */
interface RunProcesses {
  readonly pid: number;
  /** `pid` and every process it started, and they started, that still runs. */
  readonly tree: ReadonlySet<number>;
}

/**
 * A session's live run: found by the record that names `pid`, or by its launcher alone (`launchedRunsOf`) with no
 * record, as its start hook wrote none, so whatever the session's record says is another run's (T7569); then its
 * `program`, as the system describes it, names its host.
 */
export type LiveRun = (RunProcesses & { readonly record: SessionRecord }) | (RunProcesses & { readonly record: undefined; readonly program: ProcessInfo });

/** The name of the host `run` runs in: its record's, else its program's. */
export function liveRunHostNameOf(runtime: Pick<CliRuntime, 'host' | 'shippedHosts' | 'env' | 'platform'>, run: LiveRun): string {
  return run.record === undefined ? processHostNameOf(runtime, run.program) : recordHostNameOf(runtime, run.record);
}

/**
 * Whether a session runs now: in `run`; in none; or unknown, when its recorded process still runs but the system would
 * not say what it runs or list the host's processes, so `why`. Each caller picks its safe side for unknown (T4041): a
 * caller that would start a second run refuses, as one does while it runs.
 */
export type LiveRunLook =
  | { readonly kind: 'running'; readonly run: LiveRun }
  | { readonly kind: 'none' }
  | { readonly kind: 'unknown'; readonly record: SessionRecord; readonly pid: number; readonly why: string };

const NO_LIVE_RUN: LiveRunLook = { kind: 'none' };

/**
 * The AI CLI process session `id`, of team `paths.team` whose sessions are `ids`, runs in now, unless that is `own`:
 * its recorded process while it still runs the host's program and, as `teamrig sessions` tells it
 * (src/sessions/measure.ts), started before the record and is recorded by no other session since. Unknown when that
 * process still runs but the system would not describe it, or the host cannot list its processes; only a recorded
 * process that may still run the host's program costs that listing. With no such process, a tab the session's
 * launcher runs (`launchedTabOf`) is its run all the same: a start hook that timed out wrote no record for it (T7569).
 */
export async function liveRunOf(
  runtime: Pick<CliRuntime, 'files' | 'memory'> & SessionProcessRuntime,
  paths: Pick<TeamPaths, 'sessions' | 'team'>,
  ids: readonly string[],
  id: string,
  own?: number,
): Promise<LiveRunLook> {
  const records = await new SessionRecordStore(runtime.files, paths).readEach(ids);
  const record = records.get(id);
  const recorded = record === undefined ? NO_LIVE_RUN : await recordedRunOf(runtime, records, id, record, own);
  return recorded.kind === 'none' ? launchedTabOf(runtime, { session: id, team: paths.team }, own) : recorded;
}

/** {@link liveRunOf} as session `id`'s record `record`, one of `records`, tells it. */
async function recordedRunOf(
  runtime: Pick<CliRuntime, 'memory'> & SessionProcessRuntime,
  records: ReadonlyMap<string, SessionRecord | undefined>,
  id: string,
  record: SessionRecord,
  own: number | undefined,
): Promise<LiveRunLook> {
  const pid = hostPidOf(record);
  if (pid === own) {
    return NO_LIVE_RUN;
  }
  const runs = await hostSessionRunOf(runtime, pid);
  if (runs === 'other') {
    return NO_LIVE_RUN;
  }
  if (runs === 'unknown') {
    // The refusal names the process already.
    return { kind: 'unknown', record, pid, why: 'the system would not describe it' };
  }
  const rows = await runtime.memory.processes();
  if (rows === undefined) {
    return { kind: 'unknown', record, pid, why: "the host's processes could not be listed" };
  }
  const place = runningPlaces(measureSessions(records, rows)).find((running) => running.id === id);
  return place === undefined ? NO_LIVE_RUN : { kind: 'running', run: { pid: place.claudePid, tree: new Set(treeOf(place.claudePid, rows).map((row) => row.pid)), record } };
}

/**
 * The tab `who` runs in by its launcher (`launchedRunsOf`), not by its record (T7569): the earliest one, so a second
 * tab is the one told it is second. For a start whose own AI CLI is `own`, only a tab launched before its own counts,
 * and a tab whose tree holds `own` (a headless run inside it) is its run, which `isLiveRunOwn` then calls its own. None
 * when the host's processes cannot be listed: that says nothing of a run the record names, which was read before.
 */
async function launchedTabOf(runtime: SessionProcessRuntime, who: LaunchedSession, own: number | undefined): Promise<LiveRunLook> {
  const listed = await runtime.sessionProcesses.list();
  if (listed === undefined) {
    return NO_LIVE_RUN;
  }
  const runs = launchedRunsOf(listed, who, sessionProcessCheckOf(runtime));
  const above = own === undefined ? new Set<number>() : new Set(lineageOf(own, listed).map((info) => info.pid));
  const ownIndex = runs.findIndex((run) => above.has(run.launcher.pid));
  const holding = runs[ownIndex];
  const before = ownIndex === -1 ? runs : runs.slice(0, ownIndex);
  const live = holding !== undefined && holding.host.pid !== own ? holding : before[0];
  if (live === undefined) {
    return NO_LIVE_RUN;
  }
  const rows = listed.map((entry) => ({ pid: entry.info.pid, parent: entry.info.parentPid, ...(entry.startedMs === undefined ? {} : { startedMs: entry.startedMs }) }));
  return { kind: 'running', run: { pid: live.host.pid, tree: new Set(treeOf(live.host.pid, rows).map((row) => row.pid)), record: undefined, program: live.host } };
}

/** Why `name` (session `id`) gets no second run while it runs in `run`, a process of the host named `host`. */
export function liveRunText(name: string, id: string, run: LiveRun, host: string): string {
  return `${name} (session ${id}) already runs in ${host} process ${run.pid}, and a second one would work beside it on the same tasks: use its tab, or end that one first (${KIT_NAME} sessions lists what runs)`;
}

/** Why `name` (session `id`) gets no second run while `look` cannot tell whether it still runs in its recorded process of the host named `host`. */
export function unknownRunText(name: string, id: string, look: Extract<LiveRunLook, { kind: 'unknown' }>, host: string): string {
  return `${name} (session ${id}) may still run in ${host} process ${look.pid}: ${look.why}, so a second one could work beside it on the same tasks; try again, or end that one first (${KIT_NAME} sessions lists what runs)`;
}

/**
 * Whether the Claude Code process `pid` is the live run's own session, not a second one: inside its tree, or a forked
 * worker (`--fork-session --resume <the record's session or transcript>`, which Claude Code runs a /clear in, outside
 * the tab's process tree), or the background job the tab handed its conversation to (`isHandedOffJob`).
 */
export async function isLiveRunOwn(runtime: HandOffRuntime, live: LiveRun, pid: number): Promise<boolean> {
  if (live.tree.has(pid)) {
    return true;
  }
  if (await isForkedWorker(runtime, live, pid)) {
    return true;
  }
  return isHandedOffJob(runtime, live, pid);
}

/**
 * Whether the host process `pid` is a forked worker of the live run's conversation (`--fork-session --resume
 * <the record's session or transcript>`), read from its command line alone: no transcript, no process lineage.
 */
export async function isForkedWorker(runtime: HandOffRuntime, live: LiveRun, pid: number): Promise<boolean> {
  // A run found by its launcher alone names no conversation a fork could resume.
  if (live.record === undefined) {
    return false;
  }
  return sessionCommandLinesOf(runtime).isForkOf((await runtime.sessionProcesses.describe(pid))?.commandLine, live.record.hostSession);
}

/**
 * Whether the Claude Code process `pid` is the background job the live run's tab handed its conversation to (`claude
 * --bg`, or /bg in the tab): the tab's transcript ends in the host's mark that it carries on in another session
 * (`transcriptKindOf`, so not once the tab had a turn since), and it names the session the job runs as under Claude
 * Code's background host (`backgroundJobSessionOf`). The process tree does not tell this job: once the daemon that
 * started its host is replaced (a Claude Code update does that), init adopts the host, out of the tab's tree. False when
 * the record names no transcript, the host keeps none teamrig can read, the transcript cannot be read, or the host's
 * processes cannot be listed.
 */
export async function isHandedOffJob(runtime: HandOffRuntime, live: LiveRun, pid: number): Promise<boolean> {
  const transcript = live.record?.transcript;
  const reader = transcriptsIfKept(runtime);
  if (transcript === undefined || reader === undefined) {
    return false;
  }
  const tail = await runtime.files.readTail(transcript, KIND_TAIL_BYTES).catch(() => undefined);
  const handedTo = transcriptKindOf(reader, tail ?? '').continuedIn;
  if (handedTo === undefined) {
    return false;
  }
  const lineage = await runtime.sessionProcesses.lineage(pid);
  return lineage !== undefined && sessionCommandLinesOf(runtime).backgroundJobSession(lineage) === handedTo;
}
