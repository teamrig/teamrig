import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openKit, type KitReader } from '../../src/cli/kit.ts';
import { ENV } from '../../src/core/home.ts';
import { lineFrontPath, LineFrontStore } from '../../src/delivery/line-front-store.ts';
import { isRecord } from './json.ts';

/**
 * Merges of one repo land one at a time, oldest first (T4196). Each `ship.ts merge` process writes a ticket when it
 * starts, under the repo's git common dir, so every worktree of the repo sees it. A merge that is ready, its checks
 * passed or its head behind main, takes the landing turn before it lands or catches up, and keeps it through its
 * catch-ups until it lands or ends. Only the holder starts a catch-up, so main never moves past a second merge's CI run:
 * with the turn only read after the checks, ten ready merges ran ten CI runs for each landing (T8332).
 *
 * The merge of the task the lead put at the front (`teamrig pipeline front`) goes before older ones that wait, but takes
 * no turn from a holder in its CI run, which would only be run again. The front is read at each look, so one put while
 * a merge waits counts.
 *
 * A merge still in its first CI wait holds no one: waiting on it held a green merge the whole `timeoutMs` behind merges
 * that were themselves waiting (T4196).
 *
 * A holder that waits in the host line for its share steps aside meanwhile: it is behind main already and has started
 * no CI run, so a merge whose head is current with main lands past it at no cost (T8230). One that must catch up first
 * still waits for it, as it would only join the same host line. Its ticket then reads as not ready, which a merge on
 * code from before the turn takes as not holding too. When another merge took the turn meanwhile, that one keeps it.
 *
 * A ticket is live while its process runs and its heartbeat is fresh: Windows hands an ended process's id to a new
 * one within seconds under load (T990), so a running id alone could hold every newer merge back. A process that
 * ended without removing its ticket frees the turn at once, one whose id was reused at most `staleMs` after its
 * last beat.
 *
 * A holder keeps the turn while its proof of its current head is younger than `timeoutMs`, so a CI run started before
 * that still holds it and a merge stuck on one head does not hold the repo for good. A merge past it goes on and tries
 * to take the turn again.
 *
 * Two merges that take the turn at the same moment read each other's ticket and the later gives way. When both read
 * before either wrote, both go on: that costs one CI run more, never a wrong landing, as a landing reads main again.
 */

/** One merge's place in line. */
export interface Ticket {
  readonly pid: number;
  /** When its merge started, in ms since the epoch: the order merges land in. */
  readonly startedAt: number;
  /** Its last heartbeat, in ms since the epoch. */
  readonly beatAt: number;
  /** When it first asked for the turn, in ms since the epoch; null before that, while it is aside, and in a ticket written before readyAt. */
  readonly readyAt: number | null;
  /** When it began proving its current head, in ms since the epoch; null before its first proof, and in a ticket written before headAt. */
  readonly headAt: number | null;
  /** When it took the landing turn, in ms since the epoch; null while it does not hold it, and in a ticket written before turnAt. */
  readonly turnAt: number | null;
  /** The task whose change it merges; null before it asks for the turn, for a branch that names none, and in a ticket written before task. */
  readonly task: string | null;
}

/** What a merge says of itself as it asks for the turn. */
export interface TurnAsk {
  /** The task whose change it merges, or null when its branch names none. */
  readonly task: string | null;
  /** Whether its head is current with main, its checks passed. */
  readonly current: () => boolean;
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
  /** The task at the front of the line now, or null; one that cannot be read leaves the line in its usual order. */
  readonly frontTask: () => Promise<string | null>;
  readonly clock: TurnClock;
}

export interface TurnTimes {
  /** How often a waiting merge looks again. */
  readonly pollMs: number;
  /** How long a ticket stays live past its last beat. */
  readonly staleMs: number;
  /** How long a holder's proof of one head keeps the turn at most; past it another merge may take it. */
  readonly timeoutMs: number;
}

/**
 * A beat each 30 s keeps a ticket live; a catch-up's build blocks the beat for minutes, so 10 min of silence are
 * allowed. One head's proof holds 2 h: a CI run took 28 to 70 min on 12-29, past the 30 min it was before (T8332), and a
 * merge ends by itself at its own `--timeout-min`.
 */
export const TURN_TIMES: TurnTimes = { pollMs: 30_000, staleMs: 10 * 60_000, timeoutMs: 2 * 60 * 60_000 };

export interface LandingTurn {
  /** Marks this merge as proving a new head now: its first, or a catch-up's. */
  proving(): void;
  /**
   * Waits for the landing turn and takes it, saying what it waited on; returns at once while this merge holds it. The
   * first in line, the front task's merge before older ones, takes a free turn. A merge `current` with main, its checks passed, takes it past those ahead whenever
   * no one holds it or its holder is aside: it lands at once, and none of them has started a CI run. `current` is asked
   * only then, as it reads main from origin.
   */
  wait(log: (line: string) => void, ask: TurnAsk): Promise<void>;
  /** Whether this merge holds the turn: false once another took it while this one was aside or past `timeoutMs`. */
  held(): boolean;
  /** Lets merges current with main land until `stepIn`: this merge waits for its host share. */
  stepAside(): void;
  /** Takes the turn up again when it was held, its current head counted from now; `held` then says whether it still is. */
  stepIn(): void;
  /** Marks this merge live now. */
  beat(): void;
  /** Leaves the line for good: a later beat writes no ticket. Called again, it removes a ticket the first call could not. */
  end(): void;
}

const olderThan = (ticket: Ticket, own: Pick<Ticket, 'pid' | 'startedAt'>): boolean =>
  ticket.startedAt < own.startedAt || (ticket.startedAt === own.startedAt && ticket.pid < own.pid);

const clockOf = (ms: number): string => new Date(ms).toISOString().slice(11, 19);

/** Takes this process's place in line now: its merge's start is the order it takes the turn in. */
export function landingTurn(deps: TurnDeps, times: TurnTimes = TURN_TIMES): LandingTurn {
  const { store, pid, pidAlive, frontTask, clock } = deps;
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
  let turnAt: number | null = null;
  let aside = false;
  let ended = false;
  let task: string | null = null;
  const beat = (): void => {
    if (ended) return;
    tried(() => store.write({ pid, startedAt, beatAt: clock.now(), readyAt: aside ? null : readyAt, headAt, turnAt, task }));
  };
  beat();
  const own = { pid, startedAt };

  /** The other live tickets; a dead one is removed, so the next reader skips it at once. */
  const others = (): Ticket[] => {
    const now = clock.now();
    return store.list().filter(ticket => {
      if (ticket.pid === pid) return false;
      if (pidAlive(ticket.pid) && now - ticket.beatAt <= times.staleMs) return true;
      tried(() => store.remove(ticket.pid));
      return false;
    });
  };

  /** How long a ticket has held the turn on its current head, in ms; null when it does not hold it. */
  const heldMs = (ticket: Pick<Ticket, 'turnAt' | 'headAt'>): number | null =>
    ticket.turnAt === null ? null : clock.now() - Math.max(ticket.turnAt, ticket.headAt ?? 0);
  const expired = (ticket: Pick<Ticket, 'turnAt' | 'headAt'>): boolean => (heldMs(ticket) ?? 0) >= times.timeoutMs;
  /** Whether a ticket holds the turn against every other merge: one that is aside lets a current one land. */
  const holds = (ticket: Ticket): boolean => ticket.turnAt !== null && ticket.readyAt !== null && !expired(ticket);
  /** Whether a ticket, waiting for the turn or aside with it, takes it before this merge while `front` is at the front. */
  const isAhead = (ticket: Ticket, front: string | null): boolean => {
    if ((ticket.readyAt === null && ticket.turnAt === null) || expired(ticket)) return false;
    const fronted = front !== null && ticket.task === front;
    const ownFronted = front !== null && task === front;
    return fronted === ownFronted ? olderThan(ticket, own) : fronted;
  };

  const frontNow = async (): Promise<string | null> => {
    try {
      return await frontTask();
    } catch {
      return null;
    }
  };

  const held = (): boolean => {
    if (turnAt === null) return false;
    const mine = turnAt;
    const pastTime = expired({ turnAt, headAt });
    const beaten = others().some(ticket => holds(ticket) && ticket.turnAt !== null && (pastTime || ticket.turnAt < mine || (ticket.turnAt === mine && ticket.pid < pid)));
    if (!beaten) return true;
    turnAt = null;
    beat();
    return false;
  };

  /** Takes the turn, given up at once when another merge took it first. */
  const claim = (): boolean => {
    turnAt = clock.now();
    beat();
    return held();
  };

  const named = (tickets: readonly Ticket[]): string => tickets.map(ticket => `pid ${ticket.pid} started ${clockOf(ticket.startedAt)} UTC`).join(', ');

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
      // The claim is made again, so a merge that took the turn meanwhile keeps it.
      if (turnAt !== null) turnAt = headAt;
      beat();
    },
    held,
    end: () => {
      ended = true;
      turnAt = null;
      tried(() => store.remove(pid));
    },
    wait: async (log, ask) => {
      const since = clock.now();
      task = ask.task;
      readyAt ??= since;
      let said = '';
      for (;;) {
        beat();
        if (held()) break;
        // Read before the line, so nothing comes between the look at the tickets and the claim.
        const front = await frontNow();
        const line = others();
        const holders = line.filter(holds);
        const ahead = line.filter(ticket => isAhead(ticket, front));
        if (holders.length === 0 && (ahead.length === 0 || ask.current()) && claim()) {
          const stuck = line.filter(expired).map(ticket => `pid ${ticket.pid} on one head for ${Math.round((heldMs(ticket) ?? 0) / 60_000)} min`).join(', ');
          if (stuck !== '') log(`took the landing turn from a merge past ${times.timeoutMs / 60_000} min on one head (${stuck})`);
          break;
        }
        const text = holders.length > 0 ? `waiting for the landing turn, held by ${named(holders)}` : `waiting for the landing turn behind ${ahead.length} merge(s): ${named(ahead)}`;
        // A claim another merge won left no one ahead by the tickets read before it: the next look names the holder.
        if (text !== said && holders.length + ahead.length > 0) {
          log(text);
          said = text;
        }
        await clock.sleep(times.pollMs);
      }
      if (said !== '') log(`has the landing turn after ${Math.round((clock.now() - since) / 1000)} s`);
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
  const { pid, startedAt, beatAt, readyAt = null, headAt = null, turnAt = null, task = null } = body;
  if (typeof pid !== 'number' || typeof startedAt !== 'number' || typeof beatAt !== 'number') return null;
  if (readyAt !== null && typeof readyAt !== 'number') return null;
  if (headAt !== null && typeof headAt !== 'number') return null;
  if (turnAt !== null && typeof turnAt !== 'number') return null;
  if (task !== null && typeof task !== 'string') return null;
  return { pid, startedAt, beatAt, readyAt, headAt, turnAt, task };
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

/** The task the lead of the team `reader`'s environment names put at the front (`teamrig pipeline front`); null when none is, or no team is named. */
export async function frontTaskOf(reader: KitReader): Promise<string | null> {
  const team = reader.env[ENV.team]?.trim();
  if (team === undefined || team === '') return null;
  const kit = await openKit(reader, team);
  return (await new LineFrontStore(reader.files, lineFrontPath(kit.paths.state)).read())?.task ?? null;
}

let processTurn: LandingTurn | null = null;

/**
 * This process's turn, taken on the first call: a ship's own merge builds new deps each time main moves (mergeBranch),
 * and its place in line stays its first start. It beats until the merge landed (mergeRun ends it) and leaves the line
 * at the latest as the process exits.
 */
export function processLandingTurn(dir: string, git: (...args: string[]) => string, frontTask: () => Promise<string | null>): LandingTurn {
  if (processTurn !== null) return processTurn;
  const turn = landingTurn({
    store: fileTicketStore(landingDirOf(dir, git)),
    pid: process.pid,
    pidAlive: signalAlive,
    frontTask,
    clock: { now: () => Date.now(), sleep: ms => new Promise(done => setTimeout(done, ms)) },
  });
  setInterval(() => turn.beat(), TURN_TIMES.pollMs).unref();
  process.on('exit', () => turn.end());
  processTurn = turn;
  return turn;
}
