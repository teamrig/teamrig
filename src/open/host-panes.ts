import type { Files } from '../core/files.ts';
import { isNonNegativeInteger, isRecord, osErrorText, type JsonRecord } from '../core/guards.ts';
import { ID_PATTERN } from '../core/ids.ts';
import type { Mutex } from '../core/lock.ts';

/**
 * A team's record of its sessions' panes in outside terminal hosts (`TeamPaths.hostPanes`). A built-in terminal's pane
 * is found by its tab's title; a host names its panes itself, so what teamrig later focuses or closes is only known from
 * here. An open is noted before it is sent, so a second opener finds the first one's attempt while its host still
 * answers, or never does. Only teamrig writes the file: a pane id a session put there would be closed as its own.
 */

/** A pane a host opened for a session. */
export interface HostPane {
  /** The host's name in the team's config. */
  readonly host: string;
  /** The pinned path at the open (a bundle's: its manifest's). It is only compared with the pin's, never run. */
  readonly path: string;
  /** The host's own id of the pane. */
  readonly pane: string;
  /** When it opened (ms since the epoch). */
  readonly at: number;
}

/** An open that was noted and whose end is not known yet: its host still answers, gave no answer, or its opener died. */
export interface HostAttempt {
  /** The attempt's own id, so an opener ends only the attempt it made. */
  readonly id: string;
  readonly host: string;
  readonly path: string;
  /** When it was noted (ms since the epoch). */
  readonly at: number;
}

/** What the record holds of one session: its pane, and beside it the attempt that may replace it. */
export interface HostSession {
  readonly pane: HostPane | undefined;
  readonly attempt: HostAttempt | undefined;
}

/** A session with neither, which the record leaves out. */
export const NO_HOST_SESSION: HostSession = { pane: undefined, attempt: undefined };

/** The record is there and is not one teamrig can read, so whether a session has a pane is not known; `why` says so. */
export interface HostPanesUnreadable {
  readonly kind: 'unreadable';
  readonly why: string;
}

export type HostPanesRead = { readonly kind: 'read'; readonly sessions: ReadonlyMap<string, HostSession> } | HostPanesUnreadable;

export type HostPanesChange = { readonly kind: 'changed'; readonly before: HostSession; readonly now: HostSession } | HostPanesUnreadable;

const VERSION = 1;

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function paneOf(value: unknown): HostPane | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { host, path, pane, at } = value;
  return isText(host) && isText(path) && isText(pane) && isNonNegativeInteger(at) ? { host, path, pane, at } : undefined;
}

function attemptOf(value: unknown): HostAttempt | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { id, host, path, at } = value;
  return isText(id) && isText(host) && isText(path) && isNonNegativeInteger(at) ? { id, host, path, at } : undefined;
}

/** One session's entry, or undefined when a part of it does not read: a part left out is none, never a broken one. */
function sessionOf(value: unknown): HostSession | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const session = { pane: paneOf(value['pane']), attempt: attemptOf(value['attempt']) };
  const broken = (value['pane'] !== undefined && session.pane === undefined) || (value['attempt'] !== undefined && session.attempt === undefined);
  return broken || isEmpty(session) ? undefined : session;
}

function isEmpty(session: HostSession): boolean {
  return session.pane === undefined && session.attempt === undefined;
}

function jsonOf(text: string): JsonRecord | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The sessions the text holds, or undefined when any part of it is not the record's: half a record is no record. */
function sessionsOf(text: string): ReadonlyMap<string, HostSession> | undefined {
  const file = jsonOf(text);
  if (file === undefined || file['version'] !== VERSION || !isRecord(file['sessions'])) {
    return undefined;
  }
  const sessions = new Map<string, HostSession>();
  for (const [id, value] of Object.entries(file['sessions'])) {
    const session = sessionOf(value);
    if (!ID_PATTERN.test(id) || session === undefined) {
      return undefined;
    }
    sessions.set(id, session);
  }
  return sessions;
}

export class HostPanes {
  private readonly path: string;
  private readonly files: Pick<Files, 'read' | 'write'>;
  private readonly lock: Mutex;

  constructor(path: string, files: Pick<Files, 'read' | 'write'>, lock: Mutex) {
    this.path = path;
    this.files = files;
    this.lock = lock;
  }

  /** The record as it is now, without the lock: every write replaces the file whole. */
  async read(): Promise<HostPanesRead> {
    let text: string | undefined;
    try {
      text = await this.files.read(this.path);
    } catch (error) {
      return { kind: 'unreadable', why: `${this.path} could not be read: ${osErrorText(error)}` };
    }
    const sessions = text === undefined ? new Map<string, HostSession>() : sessionsOf(text);
    return sessions === undefined ? { kind: 'unreadable', why: `${this.path} is not a record of host panes teamrig can read` } : { kind: 'read', sessions };
  }

  /**
   * Hands `next` what the record holds of the session and writes what it returns, both under one hold of the lock, so
   * two openers never both find nothing. The same value back writes nothing. A record that does not read is left as it
   * is, `next` not asked. Throws LockBusyError while another process keeps the lock.
   */
  change(session: string, next: (now: HostSession) => Promise<HostSession>): Promise<HostPanesChange> {
    return this.lock.run(async () => {
      const read = await this.read();
      if (read.kind === 'unreadable') {
        return read;
      }
      const before = read.sessions.get(session) ?? NO_HOST_SESSION;
      const now = await next(before);
      if (now !== before) {
        const sessions = new Map(read.sessions).set(session, now);
        const kept = [...sessions].filter(([, entry]) => !isEmpty(entry));
        await this.files.write(this.path, `${JSON.stringify({ version: VERSION, sessions: Object.fromEntries(kept) })}\n`);
      }
      return { kind: 'changed', before, now };
    });
  }
}
