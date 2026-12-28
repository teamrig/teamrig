import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isRecord } from './json.ts';

/**
 * Merges of one repo land oldest first (T4196). Each `ship.ts merge` process writes a ticket when it starts, under
 * the repo's git common dir, so every worktree of the repo sees it. A merge whose checks passed waits while an older
 * merge's ticket is live, then reads main: it is caught up once for all the older merges that landed meanwhile,
 * where it would otherwise be caught up once per merge that landed during its own CI wait, each a CI run more.
 *
 * Only an older merge that is ready, whose checks passed, holds the turn: it lands within minutes, or catches up and
 * holds the turn through that catch-up's checks. An older merge still in its first CI wait does not: waiting on it
 * held a green merge the whole `timeoutMs` behind merges that were themselves waiting, after which all of them landed
 * at once and main moved past each again (T4196, T4270 and T4259 merges refused 11-18).
 *
 * A ready merge that waits in the host line for its share steps aside meanwhile: it is behind main already and replays
 * once however many others land first, so holding them gained it nothing and cost them up to `timeoutMs` each (T8230).
 * Its ticket then reads as not ready, which a merge on code from before this takes as not holding too.
 *
 * A ticket is live while its process runs and its heartbeat is fresh: Windows hands an ended process's id to a new
 * one within seconds under load (T990), so a running id alone could hold every newer merge back. A process that
 * ended without removing its ticket frees the turn at once, one whose id was reused at most `staleMs` after its
 * last beat.
 *
 * An older ready merge holds the turn while its proof of its current head is younger than `timeoutMs`, so a catch-up
 * started a CI run ago still holds it and one stuck on a head does not. The time out once ran from the newer merge's
 * own wait: a green merge waited 20 min behind an older one's catch-up CI, landed anyway just before it, and moved
 * main past it for one more CI run each time (T5056, #2243 on 11-22, #2764 on 11-29).
 */

/** One merge's place in line. */
export interface Ticket {
  readonly pid: number;
  /** When its merge started, in ms since the epoch: the order merges land in. */
  readonly startedAt: number;
  /** Its last heartbeat, in ms since the epoch. */
  readonly beatAt: number;
  /** When its checks first passed, in ms since the epoch; null while it waits on them, and in a ticket written before readyAt. */
  readonly readyAt: number | null;
  /** When it began proving its current head, in ms since the epoch; null before its first proof, and in a ticket written before headAt. */
  readonly headAt: number | null;
}

/** Where the repo's tickets are kept, one per process. */
export interface TicketStore {
  list(): readonly Ticket[];
  /** Writes `ticket`, replacing its process's earlier one. */
  write(ticket: Ticket): void;
  remove(pid: number): void;
}

export interface TurnClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface TurnDeps {
  readonly store: TicketStore;
  readonly pid: number;
  /** Whether a process holds the id. */
  readonly pidAlive: (pid: number) => boolean;
  readonly clock: TurnClock;
}

export interface TurnTimes {
  /** How often a waiting merge looks again. */
  readonly pollMs: number;
  /** How long a ticket stays live past its last beat. */
  readonly staleMs: number;
  /** How long an older ready merge's proof of one head holds newer merges at most; past it they land anyway. */
  readonly timeoutMs: number;
}

/**
 * A beat each 30 s keeps a ticket live; a catch-up's build blocks the beat for minutes, so 10 min of silence are
 * allowed. One head's proof holds 30 min: a catch-up's CI wait ran 16 to 17 min on 11-29 (waits of 960 s and 993 s).
 */
export const TURN_TIMES: TurnTimes = { pollMs: 30_000, staleMs: 10 * 60_000, timeoutMs: 30 * 60_000 };

export interface LandingTurn {
  /** Marks this merge as proving a new head now: its first, or a catch-up's. */
  proving(): void;
  /**
   * Marks this merge ready, its checks passed, then waits while an older ready merge of the repo is live and its
   * proof of its current head is younger than `timeoutMs`; says what it waited on. It stays ready through its
   * catch-ups, so newer merges wait on them.
   */
  wait(log: (line: string) => void): Promise<void>;
  /** Holds no newer merge from now on, ready or not, until `stepIn`: this merge waits for its host share. */
  stepAside(): void;
  /** Holds newer merges again when it was ready, its current head counted from now. */
  stepIn(): void;
  /** Marks this merge live now. */
  beat(): void;
  /** Leaves the line. */
  end(): void;
}

const olderThan = (ticket: Ticket, own: Pick<Ticket, 'pid' | 'startedAt'>): boolean =>
  ticket.startedAt < own.startedAt || (ticket.startedAt === own.startedAt && ticket.pid < own.pid);

const clockOf = (ms: number): string => new Date(ms).toISOString().slice(11, 19);

/** Takes this process's place in line now: its merge's start is the order it lands in. */
export function landingTurn(deps: TurnDeps, times: TurnTimes = TURN_TIMES): LandingTurn {
  const { store, pid, pidAlive, clock } = deps;
  const startedAt = clock.now();
  // The line only orders merges, so a write another process's read blocks on Windows never stops one: a missed beat
  // is made at the next, and a ticket left behind goes stale.
  const tried = (write: () => void): void => {
    try {
      write();
    } catch {
      // Made again at the next beat, or left to go stale.
    }
  };
  let readyAt: number | null = null;
  let headAt: number | null = null;
  let aside = false;
  const beat = (): void => tried(() => store.write({ pid, startedAt, beatAt: clock.now(), readyAt: aside ? null : readyAt, headAt }));
  beat();
  const own = { pid, startedAt };

  /** The older live tickets that are ready; a dead one is removed, so the next reader skips it at once. */
  const ahead = (): Ticket[] => {
    const now = clock.now();
    return store.list().filter(ticket => {
      if (ticket.pid === pid || !olderThan(ticket, own)) return false;
      if (pidAlive(ticket.pid) && now - ticket.beatAt <= times.staleMs) return ticket.readyAt !== null;
      tried(() => store.remove(ticket.pid));
      return false;
    });
  };

  /** When `ticket` began proving its current head: a ticket written before headAt counts from its ready time. */
  const headOf = (ticket: Ticket): number => ticket.headAt ?? ticket.readyAt ?? ticket.startedAt;

  return {
    beat,
    proving: () => {
      headAt = clock.now();
      beat();
    },
    stepAside: () => {
      aside = true;
      beat();
    },
    stepIn: () => {
      aside = false;
      headAt = clock.now();
      beat();
    },
    end: () => tried(() => store.remove(pid)),
    wait: async log => {
      const since = clock.now();
      readyAt ??= since;
      let said = '';
      for (;;) {
        beat();
        const older = ahead();
        const now = clock.now();
        const holding = older.filter(ticket => now - headOf(ticket) < times.timeoutMs);
        if (holding.length === 0) {
          const stuck = older.map(ticket => `pid ${ticket.pid} on one head for ${Math.round((now - headOf(ticket)) / 60_000)} min`).join(', ');
          if (stuck !== '') log(`older merges past ${times.timeoutMs / 60_000} min on one head (${stuck}): landing anyway`);
          else if (said !== '') log(`older merges landed or ended: going on after ${Math.round((now - since) / 1000)} s`);
          return;
        }
        const names = holding.map(ticket => `pid ${ticket.pid} started ${clockOf(ticket.startedAt)} UTC`).join(', ');
        if (names !== said) log(`checks passed; waiting for ${holding.length} older merge(s) of this repo to land first: ${names}`);
        said = names;
        await clock.sleep(times.pollMs);
      }
    },
  };
}

/** A ticket read back, or null when the file is torn or not one. */
export function parseTicket(text: string): Ticket | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(body)) return null;
  const { pid, startedAt, beatAt, readyAt = null, headAt = null } = body;
  if (typeof pid !== 'number' || typeof startedAt !== 'number' || typeof beatAt !== 'number') return null;
  if (readyAt !== null && typeof readyAt !== 'number') return null;
  if (headAt !== null && typeof headAt !== 'number') return null;
  return { pid, startedAt, beatAt, readyAt, headAt };
}

/** Tickets as `<pid>.json` files in `dir`, each written whole by a rename, so a reader never sees half of one. */
export function fileTicketStore(dir: string): TicketStore {
  const fileOf = (pid: number): string => join(dir, `${pid}.json`);
  return {
    list: () => {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return [];
      }
      const tickets: Ticket[] = [];
      for (const name of names.filter(file => /^\d+\.json$/.test(file))) {
        try {
          const ticket = parseTicket(readFileSync(join(dir, name), 'utf8'));
          if (ticket !== null) tickets.push(ticket);
        } catch {
          // Removed while listed: its merge ended.
        }
      }
      return tickets;
    },
    write: ticket => {
      mkdirSync(dir, { recursive: true });
      const part = `${fileOf(ticket.pid)}.part`;
      writeFileSync(part, JSON.stringify(ticket));
      renameSync(part, fileOf(ticket.pid));
    },
    remove: ticketPid => rmSync(fileOf(ticketPid), { force: true }),
  };
}

/** The tickets' folder: `ship-landing` in the git common dir, which every worktree of the repo shares. */
export function landingDirOf(dir: string, git: (...args: string[]) => string): string {
  return join(resolve(dir, git('rev-parse', '--git-common-dir')), 'ship-landing');
}

/** Signal 0 only checks: EPERM is a process of another user, which runs too. */
export function signalAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

let processTurn: LandingTurn | null = null;

/**
 * This process's turn, taken on the first call: a ship's own merge builds new deps each time main moves (mergeBranch),
 * and its place in line stays its first start. It beats while the process runs and leaves the line as it exits.
 */
export function processLandingTurn(dir: string, git: (...args: string[]) => string): LandingTurn {
  if (processTurn !== null) return processTurn;
  const turn = landingTurn({
    store: fileTicketStore(landingDirOf(dir, git)),
    pid: process.pid,
    pidAlive: signalAlive,
    clock: { now: () => Date.now(), sleep: ms => new Promise(done => setTimeout(done, ms)) },
  });
  setInterval(() => turn.beat(), TURN_TIMES.pollMs).unref();
  process.on('exit', () => turn.end());
  processTurn = turn;
  return turn;
}
