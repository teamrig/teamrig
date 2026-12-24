import { treeCommittedMb, treeMb, type ProcessRow } from '../delivery/memory.ts';
import type { SessionRecord } from './record.ts';

/**
 * A session running in a Claude Code process whose tree holds `treeMb` resident and has committed `committedMb`
 * (undefined where the host does not say, as with `ps`). `found` says what tells it is the session's: its own start record, or
 * only the tab its launcher runs (the record then names an ended process, or none), so the record says nothing of
 * this run: not its conversation, its transcript or when it started.
 */
export interface RunningPlace {
  readonly id: string;
  readonly state: 'running';
  readonly found: 'record' | 'launcher';
  readonly claudePid: number;
  readonly treeMb: number;
  readonly committedMb: number | undefined;
}

/** Where a session is on the host: running, closed, or never recorded. */
export type SessionPlace = RunningPlace | { readonly id: string; readonly state: 'closed' } | { readonly id: string; readonly state: 'unrecorded' };

/** The places that are running, in their order. */
export function runningPlaces(places: readonly SessionPlace[]): RunningPlace[] {
  return places.flatMap((place) => (place.state === 'running' ? [place] : []));
}

/**
 * Each session's place, in the order of `records`, from its record and the host's processes. A session runs while
 * its recorded Claude Code process is listed, did not start after the record (that is a later process given the
 * ended one's id), and no other session recorded the same process later (a /clear that bound the tab to it).
 *
 * `launched` names, per session, the AI CLI process its launcher runs now (src/open/launched-runs.ts): a session whose
 * record binds no running process runs in that one all the same, unless another session's record binds it. A start
 * hook that timed out or never ran, as under a restore that opens every tab at once, writes no record, and without this
 * every reader but `open` called a running tab closed (T7569, T7746).
 */
export function measureSessions(
  records: ReadonlyMap<string, SessionRecord | undefined>,
  rows: readonly ProcessRow[],
  launched: ReadonlyMap<string, number> = new Map(),
): SessionPlace[] {
  const owners = new Map<number, { readonly id: string; readonly atMs: number }>();
  for (const [id, record] of records) {
    const owner = record === undefined ? undefined : owners.get(record.claudePid);
    if (record !== undefined && (owner === undefined || Date.parse(record.at) > owner.atMs)) {
      owners.set(record.claudePid, { id, atMs: Date.parse(record.at) });
    }
  }
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const runningAt = (id: string, found: RunningPlace['found'], claudePid: number): RunningPlace => ({ id, state: 'running', found, claudePid, treeMb: treeMb(claudePid, rows), committedMb: treeCommittedMb(claudePid, rows) });
  return [...records].map(([id, record]): SessionPlace => {
    if (record !== undefined) {
      const row = byPid.get(record.claudePid);
      const sameProcess = row !== undefined && (row.startedMs === undefined || row.startedMs <= Date.parse(record.at));
      if (sameProcess && owners.get(record.claudePid)?.id === id) {
        return runningAt(id, 'record', record.claudePid);
      }
    }
    const tab = launched.get(id);
    const tabRow = tab === undefined ? undefined : byPid.get(tab);
    if (tab !== undefined && tabRow !== undefined && !boundElsewhere(owners.get(tab), id, tabRow)) {
      return runningAt(id, 'launcher', tab);
    }
    return record === undefined ? { id, state: 'unrecorded' } : { id, state: 'closed' };
  });
}

/**
 * Whether another session's record binds the process `row`: its newest recorder is not `id`, and recorded it after it
 * started (an older record names an ended process whose id the host gave again).
 */
function boundElsewhere(owner: { readonly id: string; readonly atMs: number } | undefined, id: string, row: ProcessRow): boolean {
  return owner !== undefined && owner.id !== id && (row.startedMs === undefined || row.startedMs <= owner.atMs);
}
