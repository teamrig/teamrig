import { RUNNING_TAIL_BYTES } from '../refresh/running.ts';
import { RefreshStore } from '../refresh/store.ts';
import { formatCutOffNote, nextCutOffNote, parseCutOffNote, type CutOffNote, type CutOffPhase } from '../restore/cut-off-note.ts';
import type { RestoreEntry, TrackEvent, TrackFacts } from '../restore/entry.ts';
import { turnStateOf, UNKNOWN_TURN, type TurnState } from '../restore/turn-state.ts';
import type { SessionScope } from './commands/hook-input.ts';
import { builtInToolsOf, transcriptsIfKept } from './host.ts';
import type { CliRuntime } from './runtime.ts';
import { tasksInProgress } from './tasks-in-progress.ts';

/** Finds the team session a hook event comes from; called only where one is needed, as it reads the team's files. */
export type ScopeLookup = () => Promise<SessionScope | undefined>;

/** What the failed turn had done, by its transcript; unknown when the host keeps none or it cannot be read. */
async function failedTurnOf({ transcriptPath, at }: TrackFacts, runtime: CliRuntime): Promise<TurnState> {
  const reader = transcriptsIfKept(runtime);
  if (reader === undefined || transcriptPath === undefined) {
    return UNKNOWN_TURN;
  }
  const text = await runtime.files.readTail(transcriptPath, RUNNING_TAIL_BYTES).catch(() => undefined);
  return text === undefined ? UNKNOWN_TURN : turnStateOf(reader, text, Buffer.byteLength(text, 'utf8') >= RUNNING_TAIL_BYTES, at);
}

/** How far the session's refresh is, in the note's words. */
async function phaseOf(store: RefreshStore, id: string): Promise<CutOffPhase> {
  const phase = (await store.state(id))?.phase;
  return phase === 'asked' || phase === 'ready' ? phase : 'none';
}

/**
 * Keeps a team session's cut-off note (src/restore/cut-off-note.ts) through its turn ends: a failed turn writes it, and
 * the next good turn end of the same conversation removes it. `before` is the session's restore entry as it was before
 * the event: a good end looks the team up only when that is marked `cutOff`, so an ordinary turn end reads nothing
 * more. A tab of no team gets no note, as it has no handover folder.
 */
export async function trackCutOff(event: TrackEvent, facts: TrackFacts, before: Promise<RestoreEntry | undefined>, scopeOf: ScopeLookup, runtime: CliRuntime): Promise<void> {
  if (event.kind !== 'error' && event.kind !== 'ready') {
    return;
  }
  const entry = await before;
  if (event.kind === 'ready' && entry?.cutOff !== true) {
    return;
  }
  const scope = await scopeOf();
  if (scope === undefined) {
    return;
  }
  const store = new RefreshStore(runtime.files, scope.kit.paths);
  const path = store.cutOffNotePath(scope.id);
  const builtIn = builtInToolsOf(runtime);
  const text = await runtime.files.read(path);
  const existing = text === undefined ? undefined : parseCutOffNote(text, builtIn);
  if (event.kind === 'ready') {
    if (existing?.hostSession === facts.hostSession) {
      await runtime.files.remove(path);
    }
    return;
  }
  const [turn, phase, tasks] = await Promise.all([failedTurnOf(facts, runtime), phaseOf(store, scope.id), tasksInProgress(runtime, scope)]);
  const next: CutOffNote = {
    hostSession: facts.hostSession,
    at: facts.at,
    failure: event.failure ?? 'unnamed',
    retries: entry?.apiError?.retries ?? 0,
    turn,
    phase,
    tasks,
  };
  await runtime.files.write(path, formatCutOffNote(nextCutOffNote(existing, next, builtIn)));
}
