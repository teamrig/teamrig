import type { LedgerRecord, QueuedStepRecord } from './ledger.ts';

/** How many past runs of a kind an estimate reads, and how many it needs at least: fewer give none. */
export const ESTIMATE_RUNS = 20;
export const ESTIMATE_MIN_RUNS = 3;

/** A queued step's record as it now stands: its end record once it ended, else its start record. */
export function latestById(ledger: readonly LedgerRecord[]): Map<string, QueuedStepRecord> {
  const latest = new Map<string, QueuedStepRecord>();
  for (const record of ledger) {
    if (record.type === 'heavy') {
      latest.set(record.id, record);
    }
  }
  return latest;
}

/** The median run time of the last passed steps of each kind, by kind; a kind with too few has none. */
export function estimatesOf(ledger: readonly LedgerRecord[]): Map<string, number> {
  const times = new Map<string, number[]>();
  const passed = [...latestById(ledger).values()].filter((record) => record.exitCode === 0 && record.endedAt !== null);
  for (const record of passed.sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))) {
    const ms = Date.parse(record.endedAt ?? '') - Date.parse(record.startedAt);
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
