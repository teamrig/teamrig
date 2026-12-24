import { parseSnapshot, snapshotDirOf, snapshotOfTranscript } from '../budget/snapshot.ts';
import { errorMessage } from '../core/guards.ts';
import { USAGE_LIMIT_ERROR, type DatedRateLimits } from '../ports/host/index.ts';
import { lastTurnEntry } from '../refresh/turn.ts';
import { applyEvent, type RestoreEntry } from '../restore/entry.ts';
import { limitResetOf } from '../restore/limit-resume.ts';
import { RestoreRegistry, restoreSessionsDir, sessionFileIn } from '../restore/registry.ts';
import { WEEK_TAIL_BYTES } from './commands/hook-turn-end-week.ts';
import type { WakeTarget } from './commands/hook-wake-scope.ts';
import { tabRateLimitsOf } from './commands/hook-wake.ts';
import { saveSnapshot } from './commands/snapshot-save.ts';
import { transcriptsIfKept, usageIfMetered } from './host.ts';
import type { CliRuntime } from './runtime.ts';

const WHO = 'teamrig wake check';

/**
 * Records in the restore entry a turn that stopped on the plan's usage limit in a host that runs no hook then, as
 * Codex CLI (T6923): only the end of its transcript tells it. The wake check that follows then holds the session until
 * the reset and sends its turn on once, as it does a tab whose hook told the stop (src/restore/limit-resume.ts). Reads
 * the transcript only while the entry says the session works. A failure is told on stderr and records nothing, so the
 * check goes on as it would without it.
 */
export async function recordLimitStop(runtime: CliRuntime, scope: WakeTarget): Promise<void> {
  try {
    const registry = new RestoreRegistry(runtime.files, restoreSessionsDir(scope.kit.paths.kitHome));
    const entry = await registry.read(scope.tab);
    if (entry?.state === 'working' && entry.endedAt === undefined && entry.transcriptPath !== undefined) {
      await recordStopOf(runtime, scope, registry, entry, entry.transcriptPath);
    }
  } catch (error) {
    runtime.out.stderr(`${WHO}: the last turn of ${scope.id} was not read for a usage limit: ${errorMessage(error)}`);
  }
}

/**
 * A stop older than the entry's last event was dealt with: a resume, a prompt or a restart came after it. One with no
 * window known to reset after it is left alone: a plan without the host stops on the same error, for good.
 */
async function recordStopOf(runtime: CliRuntime, scope: WakeTarget, registry: RestoreRegistry, entry: RestoreEntry, transcript: string): Promise<void> {
  const reader = transcriptsIfKept(runtime);
  const tail = reader === undefined ? undefined : await runtime.files.readTail(transcript, WEEK_TAIL_BYTES);
  if (reader === undefined || tail === undefined) {
    return;
  }
  const last = lastTurnEntry(reader, tail);
  if (last?.kind !== 'turn-end' || last.error !== USAGE_LIMIT_ERROR || last.at === undefined || last.at < entry.updatedAt) {
    return;
  }
  const reading = usageIfMetered(runtime)?.transcriptWeekReading?.(tail);
  if (limitResetOf(reading?.limits ?? (await tabRateLimitsOf(runtime, scope)), last.at) === undefined) {
    return;
  }
  if (reading !== undefined) {
    await saveReading(runtime, scope, entry.projectDir, reading);
  }
  const change = applyEvent(entry, { kind: 'error', code: last.error }, {
    hostSession: entry.hostSession,
    at: last.at,
    projectDir: undefined,
    transcriptPath: undefined,
    entrypoint: undefined,
    sessionKind: undefined,
    pid: undefined,
    team: undefined,
    session: undefined,
  });
  if (change.kind === 'write') {
    await registry.write(change.entry);
  }
}

/** Saves the windows the stop told as the session's snapshot, where the wake check reads its reset; its model and effort stay as last saved. */
async function saveReading(runtime: CliRuntime, scope: WakeTarget, cwd: string, reading: DatedRateLimits): Promise<void> {
  const dir = snapshotDirOf(scope.config.budget, scope.kit.paths);
  const saved = await runtime.files.read(sessionFileIn(dir, scope.tab));
  const previous = saved === undefined ? undefined : parseSnapshot(saved);
  const session = { sessionId: scope.tab, cwd, model: previous?.model ?? undefined, effort: previous?.effort ?? undefined };
  const snapshot = snapshotOfTranscript(session, reading, runtime.clock.now());
  if (snapshot !== undefined) {
    await saveSnapshot(runtime, dir, snapshot, WHO);
  }
}
