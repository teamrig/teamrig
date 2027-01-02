import { basename, dirname } from 'node:path';
import type { FolderChange } from '../core/folder-signals.ts';
import { errorCode } from '../core/guards.ts';
import type { HostLockInfo, HostShare, LockWaiter } from './host-lock.ts';
import { byAcquiredAt, parseLock, parseShare, parseWaiter, SHARE_NAME, TICKET_NAME } from './lock-records.ts';
import { type FailedEntry, type FolderLook, type Reach, RecordFolder, type RecordFolderPorts, type RecordState } from './record-folder.ts';

/** The lock file as last read: not there, a text that is no lock (still being written, or damaged), held, or never read yet. */
export type SeenLock =
  | { readonly kind: 'missing' }
  | { readonly kind: 'unknown'; readonly text: string }
  | { readonly kind: 'held'; readonly info: HostLockInfo }
  | { readonly kind: 'unread' };

/** A ticket in the line: its file name and what it says. */
export interface LineTicket {
  readonly name: string;
  readonly waiter: LockWaiter;
}

/** What one refresh of the line found. */
export interface LineLook extends FolderLook {
  /** True when a ticket, a share or the lock could not be read or removed: no step may start, as it might start past that one. */
  readonly holdsStarts: boolean;
}

export interface LineStatePorts extends RecordFolderPorts {
  /** Whether a process still runs. */
  alive(pid: number): boolean;
}

/** What a refresh found in one folder, and whether its failures hold every start. */
interface FolderResult extends FolderLook {
  readonly gates: boolean;
}

/**
 * The line of one host lock as this process keeps it in memory: the tickets, the shares, the shares set aside and the
 * lock itself. {@link refresh} reads only what changed and removes what is over: a ticket or a share whose process is
 * gone, whose time ran out or that is damaged, and a share set aside whose process is gone. One refresh runs at a time.
 */
export class LineState {
  /** The tickets' files, for a step to write and remove its own. */
  readonly tickets: RecordFolder<LockWaiter>;
  /** The shares' files, for a step to write its own. */
  readonly shares: RecordFolder<HostShare>;
  private readonly away: RecordFolder<HostShare>;
  private readonly path: string;
  private readonly ports: LineStatePorts;
  private readonly queueFolder: string;
  private readonly sharedFolder: string;
  private readonly awayFolder: string;
  private seen: SeenLock = { kind: 'unread' };
  private lockText: string | undefined;
  private heldStarts = false;

  constructor(path: string, ports: LineStatePorts) {
    this.path = path;
    this.ports = ports;
    this.queueFolder = `${path}.queue`;
    this.sharedFolder = `${path}.shared`;
    this.awayFolder = `${path}.away`;
    this.tickets = new RecordFolder(this.queueFolder, TICKET_NAME, parseWaiter, ports);
    this.shares = new RecordFolder(this.sharedFolder, SHARE_NAME, parseShare, ports);
    // Judged by its process alone, so read as a share: `parseAway` would take more of them for damaged, and remove them.
    this.away = new RecordFolder(this.awayFolder, SHARE_NAME, parseShare, ports);
  }

  /** The folders whose changes move the line. The lock's own holds much else: only the lock's name counts in it. */
  folders(): string[] {
    return [dirname(this.path), this.queueFolder, this.sharedFolder, this.awayFolder];
  }

  /** The lock file as last read. */
  get lock(): SeenLock {
    return this.seen;
  }

  /** Who holds the lock, as last read; undefined when nobody does, when its text names no holder, and when it is stale: its process is gone or its time ran out. */
  holder(): HostLockInfo | undefined {
    return this.seen.kind === 'held' && !this.isOver(this.seen.info) ? this.seen.info : undefined;
  }

  /** The tickets in line, in arrival order. */
  waiting(): LineTicket[] {
    return this.tickets.entries().flatMap(({ name, state }) => (state.kind === 'record' ? [{ name, waiter: state.record }] : []));
  }

  /** The steps sharing the host, oldest first. */
  sharing(): HostShare[] {
    return recordsOf(this.shares).sort(byAcquiredAt);
  }

  /** Each process the line names, once: when one ends, the line changes with no file changing. */
  pids(): Set<number> {
    const named = [...recordsOf(this.tickets), ...recordsOf(this.shares), ...recordsOf(this.away)].map(({ pid }) => pid);
    return new Set(this.seen.kind === 'held' ? [...named, this.seen.info.pid] : named);
  }

  /** Takes in the lock this process just wrote, so the signal of its own write shows no change. */
  tookLock(text: string): void {
    this.keepLock(text);
  }

  /**
   * Brings the line up to date after `changes`, the folder signals since the last refresh, or by every file's stamp.
   * `own` names this process's tickets, which are never removed here: their steps end their own waits. Only a folder that
   * cannot be listed throws.
   */
  async refresh(changes: 'stamps' | readonly FolderChange[], own: ReadonlySet<string>): Promise<LineLook> {
    const reachOf = (folder: string): Reach => (changes === 'stamps' ? 'stamps' : reachIn(folder, changes));
    return this.look(reachOf(this.queueFolder), reachOf(this.sharedFolder), reachOf(this.awayFolder), own);
  }

  /**
   * {@link refresh} for a step about to take its turn, under the admit file: the lock, the shares and the shares set aside
   * are read whole, as a stamp may not decide that the host has room. The tickets, which decide the order alone, go by stamp.
   * The caller reads the ended markers only after it, so a step that ends meanwhile is seen running or ended, never neither.
   */
  async refreshToTake(own: ReadonlySet<string>): Promise<LineLook> {
    return this.look('stamps', 'read', 'read', own);
  }

  /** The tickets first: a step writes its share before it removes its ticket, so one that starts meanwhile is seen in at least one. */
  private async look(tickets: Reach, shares: Reach, away: Reach, own: ReadonlySet<string>): Promise<LineLook> {
    const isOver = (entry: LockWaiter | HostShare): boolean => this.isOver(entry);
    const results: FolderResult[] = [
      { ...(await refreshed(this.tickets, tickets, isOver, own)), gates: true },
      { ...(await this.readLock()), gates: true },
      { ...(await refreshed(this.shares, shares, isOver)), gates: true },
      // Not by its expiry: a merge may wait on its checks past the time its share was taken for.
      { ...(await refreshed(this.away, away, ({ pid }) => !this.ports.alive(pid))), gates: false },
    ];
    const holdsStarts = results.some(({ gates, failed }) => gates && failed.length > 0);
    // A file read again at last may say what it said before, yet steps it held may start now.
    const changed = results.some((each) => each.changed) || holdsStarts !== this.heldStarts;
    this.heldStarts = holdsStarts;
    return { changed, failed: results.flatMap(({ failed }) => failed), holdsStarts };
  }

  private isOver({ expiresAt, pid }: Pick<HostLockInfo, 'expiresAt' | 'pid'>): boolean {
    return Date.parse(expiresAt) <= this.ports.clock.now() || !this.ports.alive(pid);
  }

  /** Reads the lock, one small file, whole: a folder that holds much else is not listed for it. A failed read keeps what was last read. */
  private async readLock(): Promise<FolderLook> {
    try {
      return { changed: this.keepLock(await this.ports.files.read(this.path)), failed: [] };
    } catch (error) {
      return { changed: false, failed: [{ folder: dirname(this.path), name: basename(this.path), code: errorCode(error) ?? 'no code' }] };
    }
  }

  /** Keeps `text` as the lock's, undefined for none: true when that says something new. */
  private keepLock(text: string | undefined): boolean {
    const changed = this.seen.kind === 'unread' || this.lockText !== text;
    this.lockText = text;
    if (changed) {
      this.seen = seenLock(text);
    }
    return changed;
  }
}

function seenLock(text: string | undefined): SeenLock {
  if (text === undefined) {
    return { kind: 'missing' };
  }
  const info = parseLock(text);
  return info === undefined ? { kind: 'unknown', text } : { kind: 'held', info };
}

function recordsOf<T extends { readonly id: string }>(folder: RecordFolder<T>): T[] {
  return folder.entries().flatMap(({ state }) => (state.kind === 'record' ? [state.record] : []));
}

/** What to look at in `folder` after `changes`: the names told in it, or every stamp when a change there has no name. */
function reachIn(folder: string, changes: readonly FolderChange[]): Reach {
  const names = new Set<string>();
  for (const change of changes.filter((each) => each.folder === folder)) {
    if (change.name === undefined) {
      return 'stamps';
    }
    names.add(change.name);
  }
  return names;
}

/** Refreshes `folder`, then removes each file that is damaged or `isOver`, but those in `own` and those it just failed to read. */
async function refreshed<T extends { readonly id: string }>(folder: RecordFolder<T>, reach: Reach, isOver: (record: T) => boolean, own: ReadonlySet<string> = new Set()): Promise<FolderLook> {
  const { changed, failed } = await folder.refresh(reach);
  const passed = new Set([...own, ...failed.map(({ name }) => name)]);
  const mustGo = (state: RecordState<T>): boolean => state.kind === 'damaged' || (state.kind === 'record' && isOver(state.record));
  const refused: FailedEntry[] = [];
  let removed = false;
  for (const { name } of folder.entries().filter((entry) => !passed.has(entry.name) && mustGo(entry.state))) {
    const removal = await folder.removeWhen(name, mustGo);
    if (removal.kind === 'failed') {
      refused.push(removal.entry);
    } else {
      // Kept says it was renewed since it was last read, which is a change too.
      removed = true;
    }
  }
  return { changed: changed || removed, failed: [...failed, ...refused] };
}
