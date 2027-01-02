import { movedStartOf, NO_START_MARKS, StartMarks } from '../../hooks/start-marks.ts';
import type { StartKind } from '../../ports/host/index.ts';
import { SessionLog } from '../../sessions/log.ts';
import { SessionRecordStore, type SessionRecord } from '../../sessions/record.ts';
import { agedLogOf } from '../aged-logs.ts';
import { SESSION_START_LIMIT_MS } from '../hook-timeouts.ts';
import { missedStartOf, type HooklessReopen } from '../hookless-reopen.ts';
import type { Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { recordPromptSession, recordSessionStart } from './hook-session-record.ts';

/**
 * The starts a tab missed because its session-start hook did not run or was cut at its time limit (T7644, T8093), told
 * by the marks that hook leaves (hooks/start-marks.ts), and given by the tab's next prompt.
 */

/** A start the prompt gives in the start hook's place. */
export interface MissedStart {
  /** Undefined when the host did not say why the session started. */
  readonly kind: StartKind | undefined;
  /** When the missed start began, epoch ms: a refresh taken since was taken by it, and told to no one. */
  readonly since: number;
  /** Marks it given, just before the reply prints. False leaves it out of the reply, as it would come at every prompt. */
  give(): Promise<boolean>;
}

/** The tab a prompt came from: its team session and its conversation. */
export interface PromptTab {
  readonly id: string;
  readonly hostSession: string;
  readonly transcript: string | undefined;
}

function startMarksIn(runtime: CliRuntime, kit: Pick<Kit, 'paths'>): StartMarks {
  return new StartMarks(agedLogOf(runtime, kit.paths, 'bind-hints'));
}

/**
 * Marks the start of `conversation` given; false when the log cannot be written, or when this hook, started at
 * `startedAt`, outlived its time limit: the host had cut it by then, so what it prints reaches no one.
 */
async function markGiven(runtime: CliRuntime, marks: StartMarks, conversation: string, startedAt: number): Promise<boolean> {
  const now = runtime.clock.now();
  if (now - startedAt >= SESSION_START_LIMIT_MS) {
    return false;
  }
  try {
    await marks.give(conversation, new Date(now));
    return true;
  } catch {
    return false;
  }
}

/**
 * Marks the start of `conversation` begun, before its slow reads, and returns what marks it given once it printed. A
 * mark that cannot be written never stops the start; with no conversation known there is none to mark.
 */
export async function beginStart(runtime: CliRuntime, kit: Pick<Kit, 'paths'>, conversation: string | undefined, kind: StartKind | undefined): Promise<() => Promise<void>> {
  if (conversation === undefined) {
    return async () => undefined;
  }
  const startedAt = runtime.clock.now();
  const marks = startMarksIn(runtime, kit);
  await marks.begin(conversation, kind, new Date(startedAt)).catch(() => undefined);
  return async () => {
    await markGiven(runtime, marks, conversation, startedAt);
  };
}

/** The reopen of session `id` whose start no hook recorded (`missedStartOf`); none when the session log cannot be read. */
async function missedReopenOf(runtime: CliRuntime, kit: Pick<Kit, 'paths'>, record: SessionRecord | undefined, id: string): Promise<HooklessReopen | undefined> {
  try {
    const { records } = await new SessionLog(runtime.files, kit.paths.sessionLog).read();
    return missedStartOf(records, record, id);
  } catch {
    return undefined;
  }
}

/**
 * The start the tab of this prompt missed, undefined when it missed none; either way the session's record names this
 * conversation after it, unless another tab of the session is live. It finds, in this order: a start begun and not
 * given; a reopen no start hook ran for (T7644); and, for a conversation with no mark at all, a record that was still
 * on the conversation before it, as the hook of a /clear was cut before its first mark. The record is written before
 * the start's slow reads (T7807), and as that hides the miss, the start is marked begun around it, so a prompt cut
 * later leaves it to the next one. Never throws: what cannot be read counts as no missed start.
 */
export async function missedStartAtPrompt(runtime: CliRuntime, kit: Pick<Kit, 'paths'>, ids: readonly string[], { id, hostSession, transcript }: PromptTab): Promise<MissedStart | undefined> {
  const startedAt = runtime.clock.now();
  const marks = startMarksIn(runtime, kit);
  const store = new SessionRecordStore(runtime.files, kit.paths);
  const read = await marks.of(hostSession).catch(() => NO_START_MARKS);
  const begin = (kind: StartKind): Promise<void> => marks.begin(hostSession, kind, new Date(startedAt)).catch(() => undefined);
  const give = (): Promise<boolean> => markGiven(runtime, marks, hostSession, startedAt);
  // Not open before this prompt, and its record has moved: it is found once, so it is given whatever the log says.
  const giveOnce = async (): Promise<boolean> => {
    await give();
    return true;
  };
  if (read.open !== undefined) {
    await recordSessionStart(runtime, kit, ids, id, hostSession, transcript, read.open.kind);
    return { ...read.open, give };
  }
  // A record that cannot be read is not a missing one, which would read as a missed reopen.
  const before = await store.read(id).then(
    (record) => ({ record }),
    () => undefined,
  );
  const reopen = before === undefined ? undefined : await missedReopenOf(runtime, kit, before.record, id);
  if (reopen !== undefined) {
    const kind = reopen.resumed === hostSession ? 'resumed' : 'new';
    const given = read.givenAt !== undefined && read.givenAt >= reopen.at;
    if (!given) {
      await begin(kind);
    }
    await recordSessionStart(runtime, kit, ids, id, hostSession, transcript, kind);
    return given ? undefined : { kind, since: startedAt, give: giveOnce };
  }
  await recordPromptSession(runtime, kit, ids, id, hostSession, transcript);
  if (read.marked) {
    return undefined;
  }
  const kind = movedStartOf(before?.record, await store.read(id).catch(() => undefined), hostSession);
  if (kind === undefined) {
    return undefined;
  }
  await begin(kind);
  return { kind, since: startedAt, give: giveOnce };
}
