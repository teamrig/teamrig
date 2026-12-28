import { isNonNegativeInteger, isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import { hostSessionOf, isHostSessionId } from '../core/host-session.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { parseObject } from '../core/jsonl.ts';
import { MS_PER_MINUTE } from '../core/time.ts';
import { hostModesField, type HostModes } from '../open/host-modes.ts';
import { isTurnFailure, type ModesOnResume, type TurnFailure } from '../ports/host/index.ts';
import { owesApiRetry } from './api-error.ts';
import { holdsLimitStop } from './limit-resume.ts';
import { errorNameOf } from './turn-error.ts';

/**
 * A Claude Code session as the restore after a reboot sees it: where it runs and what it was doing at its
 * last hook event. `hook restore-track` writes one on each start, prompt, turn end, API error and end, and
 * `hook tool-end` at a tool's end every few minutes, so a session the shutdown killed is one whose last event left
 * it open, or ended it with no reason of its own.
 */

/** What the session was doing at its last event: waiting for a prompt, in a turn, or stopped by an API error. */
export type ActivityState = 'ready' | 'working' | 'error';

const ACTIVITY_STATES: readonly ActivityState[] = ['ready', 'working', 'error'];

/** The ends a person or Claude Code chose; any other end (`other`) may be the shutdown closing the terminal. */
export const INTENTIONAL_END_REASONS: ReadonlySet<string> = new Set(['clear', 'resume', 'logout', 'prompt_input_exit']);

/** The reason an end without one of Claude Code's own is recorded under. */
export const OTHER_END = 'other';

export interface RestoreEntry {
  readonly hostSession: string;
  /** The folder it started in, kept from its first event: a later `cd` does not move it. */
  readonly projectDir: string;
  readonly transcriptPath: string | undefined;
  /**
   * How the host was started, in its own word (`SessionIdentity.startedAs`); with `sessionKind` the host's launcher
   * reads from it where the session ran, and only a tab is reopened.
   */
  readonly entrypoint: string | undefined;
  /** The session's kind in the host's own word (`SessionIdentity.sessionKind`). */
  readonly sessionKind: string | undefined;
  /** Its Claude Code's process id at its last event. */
  readonly pid: number | undefined;
  /** `$TEAMRIG_TEAM` and `$TEAMRIG_SESSION` at its last event: a session `teamrig launch` started. */
  readonly team: string | undefined;
  readonly session: string | undefined;
  readonly state: ActivityState;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Restores tried since its last start; past the limit it is given up. */
  readonly restoreAttempts: number;
  /** When a restore last reopened it; its next start clears it. */
  readonly restoredAt: number | undefined;
  /** When an end came, and its reason. */
  readonly endedAt: number | undefined;
  readonly endReason: string | undefined;
  /**
   * The API error its last turn ended on, and the wake check's retries of it (src/restore/api-error.ts); left out
   * while its last turn ended well. Optional, as an entry written before it has none; an older teamrig that rewrites
   * the entry drops it, which only loses the retry count.
   */
  readonly apiError?: ApiErrorState | undefined;
  /**
   * A turn failed and none has ended well since, so a cut-off note (src/restore/cut-off-note.ts) may be there for the
   * next good turn end to remove. Apart from `apiError`, as a start after a restore drops that one while the note
   * stays. Optional, as an entry written before it has none; an older teamrig that rewrites the entry drops it, which
   * only leaves the note behind.
   */
  readonly cutOff?: true | undefined;
  /**
   * The shipped host the session ran in, as `--host` names it; left out for the default host, so an entry reads the
   * same to a teamrig that keeps no host (as `SessionRecord.host`). A restore reopens the session in that host (T5059).
   */
  readonly host?: string | undefined;
  /**
   * The host's mode variables the session ran with (src/open/host-modes.ts), so a restore resumes it in them (T6048);
   * left out for a host that declares none, for a resume of a host session no entry held (T6500) and in an entry
   * written before they were kept, which then resumes in the restoring command's environment.
   */
  readonly modes?: HostModes | undefined;
  /**
   * When the owner last prompted in this tab: a prompt teamrig did not submit (src/restore/prompt-marks.ts). `meeting
   * end` reads it with `lastPromptByKit` (#921). Optional, as an entry written before it has none.
   */
  readonly ownerPromptAt?: number | undefined;
  /** Whether teamrig submitted the tab's latest prompt, so its current turn is one teamrig started, not the owner. */
  readonly lastPromptByKit?: boolean | undefined;
}

/** A turn that ended on an API error, and the retries the wake check sent since the session's last good turn. */
export interface ApiErrorState {
  /** The error Claude Code named (src/restore/turn-error.ts); undefined when neither the payload nor the transcript named one. */
  readonly code: string | undefined;
  /**
   * Why the latest failed turn failed, as the host's adapter sorts its code. Optional, as an entry written before it
   * has none: read it through `failureOf` (src/restore/failure-class.ts).
   */
  readonly failure?: TurnFailure | undefined;
  /** When the latest failed turn ended. */
  readonly failedAt: number;
  /** The retries sent since the last good turn: a retry that fails again keeps the count, so the limit holds. */
  readonly retries: number;
  /** When the latest retry was sent; undefined before the first. */
  readonly retriedAt: number | undefined;
}

/**
 * The least time between two writes a tool's end makes: often enough that a session's entry stays within minutes
 * of its transcript through a long turn (the fleet check reads a larger gap as a tab running without its hooks),
 * rare enough that most tool ends only read the entry.
 */
export const TOOL_END_WRITE_MS = 5 * MS_PER_MINUTE;

/**
 * A hook event, as the tracker reads it. A tool's end (`tool`) in the main thread says the session is in a turn; a
 * helper's says only that its hooks run. A turn that failed (`error`) carries the API error it ended on
 * (src/restore/turn-error.ts), undefined when neither the payload nor the transcript names one, and its class.
 */
export type TrackEvent =
  | { readonly kind: 'start' }
  | { readonly kind: 'working'; readonly by?: PromptBy }
  | { readonly kind: 'tool'; readonly mainThread: boolean }
  | { readonly kind: 'ready' }
  | { readonly kind: 'error'; readonly code: string | undefined; readonly failure?: TurnFailure | undefined }
  | { readonly kind: 'end'; readonly reason: string | undefined };

/** Who submitted a prompt: teamrig, by the mark it set (src/restore/prompt-marks.ts), or the owner. */
export type PromptBy = 'teamrig' | 'owner';

/** What an event tells about its session; undefined where it does not say. */
export interface TrackFacts {
  readonly hostSession: string;
  readonly at: number;
  readonly projectDir: string | undefined;
  readonly transcriptPath: string | undefined;
  readonly entrypoint: string | undefined;
  readonly sessionKind: string | undefined;
  readonly pid: number | undefined;
  readonly team: string | undefined;
  readonly session: string | undefined;
  /** The shipped host the hook ran for; undefined for the default host. */
  readonly host?: string | undefined;
  /** The host's mode variables the session runs with; undefined for a host that declares none, or a resume that cannot tell them. */
  readonly modes?: HostModes | undefined;
  /** Which modes a resumed or compacted session of the host runs in (the host port's `childEnv.modesOnResume`); left out, `environment`. */
  readonly modesOnResume?: ModesOnResume | undefined;
}

export type TrackChange = { readonly kind: 'write'; readonly entry: RestoreEntry } | { readonly kind: 'remove' } | { readonly kind: 'none' };

/** The entry's `host` field, left out for none. */
function hostOf(host: string | undefined): Pick<RestoreEntry, 'host'> {
  return host === undefined ? {} : { host };
}

/** The entry's `modes` field, left out for none. */
function entryModes(modes: HostModes | undefined): Pick<RestoreEntry, 'modes'> {
  return modes === undefined ? {} : { modes };
}

/**
 * The modes an entry records at an event. On a host whose sessions keep the modes they began with through a resume
 * (`modesOnResume` `kept`), the entry's first start sets them, whatever a resuming environment sets; a first event that
 * is no start (a session begun before teamrig saw it) records none, and an entry that knows none (a resume no entry
 * held) never takes a later event's guess (T6500). On any other host a session runs in its latest environment's modes,
 * so each event that names them records them, and one naming none keeps the entry's.
 */
function eventModes(existing: RestoreEntry | undefined, event: TrackEvent, facts: TrackFacts): HostModes | undefined {
  if (facts.modesOnResume !== 'kept') {
    return facts.modes ?? existing?.modes;
  }
  if (existing !== undefined) {
    return existing.modes;
  }
  return event.kind === 'start' ? facts.modes : undefined;
}

/** `entry` with its failed turn's state, left out when there is none. */
function withApiError(entry: RestoreEntry, apiError: ApiErrorState | undefined): RestoreEntry {
  return apiError === undefined ? entry : { ...entry, apiError };
}

/** The mark of a failed turn no good one followed, left out when there is none. */
function cutOffMark(marked: boolean): Pick<RestoreEntry, 'cutOff'> {
  return marked ? { cutOff: true } : {};
}

/** `entry` with who prompted in it last and when the owner did, each left out when it is not known. */
function withPrompts(entry: RestoreEntry, ownerPromptAt: number | undefined, lastPromptByKit: boolean | undefined): RestoreEntry {
  return { ...entry, ...(ownerPromptAt === undefined ? {} : { ownerPromptAt }), ...(lastPromptByKit === undefined ? {} : { lastPromptByKit }) };
}

/** Who prompted, as a prompt by `by` stamps it on the entry: the owner's moves `ownerPromptAt`; with no `by`, as it was. */
function promptedBy(existing: RestoreEntry | undefined, by: PromptBy | undefined, at: number): { readonly ownerPromptAt: number | undefined; readonly lastPromptByKit: boolean | undefined } {
  if (by === undefined) {
    return { ownerPromptAt: existing?.ownerPromptAt, lastPromptByKit: existing?.lastPromptByKit };
  }
  return { ownerPromptAt: by === 'owner' ? at : existing?.ownerPromptAt, lastPromptByKit: by === 'teamrig' };
}

/**
 * How an event changes a session's entry. An end the person or Claude Code chose removes it: nothing is
 * left to restore. A start begins it afresh (ready, no restore pending). A first event that names no folder
 * writes nothing, since a tab cannot be reopened nowhere. A tool's end in the main thread marks it working (a
 * helper's runs on past its turn's end, and keeps the state), and either writes only once
 * `TOOL_END_WRITE_MS` passed since the entry's last write.
 *
 * A failed turn records its error and keeps the retry count; a good turn end clears both, and so does a start with
 * nothing left to send the turn on. A prompt keeps them, since a retry's own prompt starts the turn that may fail again.
 * Its `cutOff` mark stays through every start too: only a good turn end clears it.
 *
 * A prompt whose submitter is known stamps who prompted (#921): the owner's moves `ownerPromptAt`, and
 * `lastPromptByKit` says whether teamrig's started the turn. Every other event keeps both, a start too: a resumed
 * tab is the same tab the owner prompted in.
 */
export function applyEvent(existing: RestoreEntry | undefined, event: TrackEvent, facts: TrackFacts): TrackChange {
  if (event.kind === 'end' && event.reason !== undefined && INTENTIONAL_END_REASONS.has(event.reason)) {
    return { kind: 'remove' };
  }
  if (event.kind === 'tool' && existing !== undefined && existing.endedAt === undefined && facts.at - existing.updatedAt < TOOL_END_WRITE_MS) {
    return { kind: 'none' };
  }
  const projectDir = existing?.projectDir ?? facts.projectDir;
  if (projectDir === undefined) {
    return { kind: 'none' };
  }
  const prompts = promptedBy(existing, event.kind === 'working' ? event.by : undefined, facts.at);
  const base: RestoreEntry = withPrompts({
    hostSession: facts.hostSession,
    projectDir,
    transcriptPath: facts.transcriptPath ?? existing?.transcriptPath,
    entrypoint: facts.entrypoint ?? existing?.entrypoint,
    sessionKind: facts.sessionKind ?? existing?.sessionKind,
    pid: facts.pid ?? existing?.pid,
    team: facts.team ?? existing?.team,
    session: facts.session ?? existing?.session,
    state: existing?.state ?? 'ready',
    createdAt: existing?.createdAt ?? facts.at,
    updatedAt: facts.at,
    restoreAttempts: existing?.restoreAttempts ?? 0,
    restoredAt: existing?.restoredAt,
    endedAt: undefined,
    endReason: undefined,
    ...hostOf(facts.host ?? existing?.host),
    ...entryModes(eventModes(existing, event, facts)),
    ...cutOffMark(existing?.cutOff === true && event.kind !== 'ready'),
  }, prompts.ownerPromptAt, prompts.lastPromptByKit);
  const kept = existing?.apiError;
  switch (event.kind) {
    case 'end':
      return { kind: 'write', entry: withApiError({ ...base, endedAt: facts.at, endReason: event.reason ?? OTHER_END }, kept) };
    case 'start': {
      const started: RestoreEntry = { ...base, state: 'ready', restoreAttempts: 0, restoredAt: undefined };
      // A tab reopened while its failed turn waits for the usage limit's reset (T6924) or for its next retry keeps the
      // error, so the wake check still sends the turn on.
      const waits = existing !== undefined && (holdsLimitStop(existing) || owesApiRetry(existing, facts.at));
      return { kind: 'write', entry: waits ? withApiError({ ...started, state: 'error' }, kept) : started };
    }
    case 'tool':
      return { kind: 'write', entry: withApiError(event.mainThread ? { ...base, state: 'working' } : base, kept) };
    case 'working':
      return { kind: 'write', entry: withApiError({ ...base, state: 'working' }, kept) };
    case 'ready':
      return { kind: 'write', entry: { ...base, state: 'ready' } };
    case 'error': {
      const { code, failure } = event;
      const apiError: ApiErrorState = {
        code,
        ...(failure === undefined ? {} : { failure }),
        failedAt: facts.at,
        retries: kept?.retries ?? 0,
        retriedAt: kept?.retriedAt,
      };
      return { kind: 'write', entry: { ...base, state: 'error', apiError, cutOff: true } };
    }
  }
}

function isoOf(ms: number | undefined): string | undefined {
  return ms === undefined ? undefined : new Date(ms).toISOString();
}

/** A JSON object of an entry's file: its values text, counts or, for the failed turn's state, a nested object. */
type EntryFields = Readonly<Record<string, string | number | boolean | Readonly<Record<string, string | number | undefined>> | undefined>>;

/** The entry as its file's JSON object: times as ISO instants, fields that are not set undefined, which JSON leaves out. */
export function entryRecord(entry: RestoreEntry): EntryFields {
  const { apiError } = entry;
  return {
    claudeSession: entry.hostSession,
    projectDir: entry.projectDir,
    transcriptPath: entry.transcriptPath,
    entrypoint: entry.entrypoint,
    sessionKind: entry.sessionKind,
    pid: entry.pid,
    team: entry.team,
    session: entry.session,
    state: entry.state,
    createdAt: isoOf(entry.createdAt),
    updatedAt: isoOf(entry.updatedAt),
    restoreAttempts: entry.restoreAttempts,
    restoredAt: isoOf(entry.restoredAt),
    endedAt: isoOf(entry.endedAt),
    endReason: entry.endReason,
    host: entry.host,
    modes: entry.modes,
    apiError: apiError === undefined ? undefined : {
      code: apiError.code,
      failure: apiError.failure,
      failedAt: isoOf(apiError.failedAt),
      retries: apiError.retries,
      retriedAt: isoOf(apiError.retriedAt),
    },
    cutOff: entry.cutOff,
    ownerPromptAt: isoOf(entry.ownerPromptAt),
    lastPromptByKit: entry.lastPromptByKit,
  };
}

/** The entry's file text: `entryRecord` as indented JSON. */
export function formatEntry(entry: RestoreEntry): string {
  return `${JSON.stringify(entryRecord(entry), null, 2)}\n`;
}

/** An optional instant; null when it is there but not an instant. */
function instantField(record: JsonRecord, key: string): number | undefined | null {
  if (record[key] === undefined) {
    return undefined;
  }
  const text = stringField(record, key);
  const ms = text === undefined ? Number.NaN : Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
}

/** An optional team or session id, which a tab's command line carries; null when it is there but not an id. */
function idField(record: JsonRecord, key: string): string | undefined | null {
  if (record[key] === undefined) {
    return undefined;
  }
  const id = stringField(record, key);
  return id !== undefined && ID_PATTERN.test(id) ? id : null;
}

function activityOf(text: string | undefined): ActivityState | undefined {
  return ACTIVITY_STATES.find((state) => state === text);
}

/**
 * The failed turn's state a file holds; undefined when there is none or it is damaged. A damaged one never skips the
 * entry, which the restore after a reboot needs: it only loses the retry count. A class this teamrig does not know, as
 * a later one may write, loses the class alone, and a code that is no plain word (`errorNameOf`) loses the code alone.
 */
function apiErrorOf(value: unknown): ApiErrorState | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const code = stringField(value, 'code');
  const failedAt = instantField(value, 'failedAt');
  const retriedAt = instantField(value, 'retriedAt');
  const retries = value['retries'];
  if ((value['code'] !== undefined && code === undefined) || failedAt === undefined || failedAt === null || retriedAt === null || !isNonNegativeInteger(retries)) {
    return undefined;
  }
  const failure = value['failure'];
  return { code: errorNameOf(code), ...(isTurnFailure(failure) ? { failure } : {}), failedAt, retries, retriedAt };
}

/** An entry file's text; undefined when it is damaged or of another shape, which the restore then skips. */
export function parseEntry(text: string): RestoreEntry | undefined {
  const record = parseObject(text.trim());
  return record === undefined ? undefined : entryOfRecord(record);
}

/**
 * The entry an `entryRecord` object holds; undefined when it is of another shape. The files carry no format, so a
 * later teamrig's entry, naming the session `hostSession` (T4762), is told by that field alone.
 */
export function entryOfRecord(record: JsonRecord): RestoreEntry | undefined {
  const hostSession = hostSessionOf(record, 'claudeSession');
  const projectDir = stringField(record, 'projectDir');
  const state = activityOf(stringField(record, 'state'));
  const createdAt = instantField(record, 'createdAt');
  const updatedAt = instantField(record, 'updatedAt');
  const restoredAt = instantField(record, 'restoredAt');
  const endedAt = instantField(record, 'endedAt');
  const team = idField(record, 'team');
  const session = idField(record, 'session');
  const host = idField(record, 'host');
  const rawPid = record['pid'];
  const pid = rawPid === undefined ? undefined : isNonNegativeInteger(rawPid) ? rawPid : null;
  const restoreAttempts = record['restoreAttempts'];
  if (
    hostSession === undefined ||
    !isHostSessionId(hostSession) ||
    projectDir === undefined ||
    state === undefined ||
    createdAt === undefined ||
    createdAt === null ||
    updatedAt === undefined ||
    updatedAt === null ||
    restoredAt === null ||
    endedAt === null ||
    team === null ||
    session === null ||
    host === null ||
    !isNonNegativeInteger(restoreAttempts) ||
    pid === null
  ) {
    return undefined;
  }
  const entry: RestoreEntry = {
    hostSession,
    projectDir,
    transcriptPath: stringField(record, 'transcriptPath'),
    entrypoint: stringField(record, 'entrypoint'),
    sessionKind: stringField(record, 'sessionKind'),
    pid,
    team,
    session,
    state,
    createdAt,
    updatedAt,
    restoreAttempts,
    restoredAt,
    endedAt,
    endReason: stringField(record, 'endReason'),
    ...hostOf(host),
    // A damaged one costs only the modes: the restore after a reboot still needs the entry.
    ...entryModes(hostModesField(record['modes'])),
    ...cutOffMark(record['cutOff'] === true),
  };
  // A damaged prompt stamp never skips the entry, which the restore needs: it reads as no stamp.
  const ownerPromptAt = instantField(record, 'ownerPromptAt') ?? undefined;
  const byKit = record['lastPromptByKit'];
  return withPrompts(withApiError(entry, apiErrorOf(record['apiError'])), ownerPromptAt, typeof byKit === 'boolean' ? byKit : undefined);
}
