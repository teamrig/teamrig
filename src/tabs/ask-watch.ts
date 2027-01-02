import type { Files } from '../core/files.ts';
import { isNonNegativeInteger, isRecord, numberField, recordField, stringField } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import type { AskingTab } from './needs-you.ts';

/**
 * Which asking tabs still run, and which tab of the team looks for the ones that ended (T8455). An asking tab that
 * crashes changes no file, so some tab has to look at its process while the ask shows. Each look at what a process runs
 * starts a program (a PowerShell on Windows, a `ps` elsewhere), so a look asks the cheap question, whether the process
 * is there, and takes what it runs from a proof kept for ASK_PROOF_MS. And one tab looks for the whole team: it holds
 * the watch for ASK_WATCH_LEASE_MS, renewed at each of its looks, and marks the asks changed once one ended, which the
 * other tabs follow as they follow any change of an ask.
 */

/** How soon the watching tab looks again: the hand's tick (src/mod/needs-you-hand.ts NEEDS_YOU_TICK_MS). */
export const ASKS_RECHECK_MS = 10_000;

/**
 * How long a process proved to run its session is taken to, while it is alive. The system may give an ended process's
 * id to another program between two looks, and that ask then shows for at most this long.
 */
export const ASK_PROOF_MS = 5 * 60_000;

/** How long a tab keeps the watch after its last look: a watching tab that closed is followed by another within this. */
export const ASK_WATCH_LEASE_MS = 60_000;

/** One ask's process, proved to run its session at `provedAt` (epoch ms). */
export interface AskProof {
  readonly pid: number;
  readonly since: string;
  readonly provedAt: number;
}

/** The team's watch: the session whose tab looks until `until` (epoch ms), and the proof of each session's ask. */
export interface AskWatch {
  readonly holder: string | null;
  readonly until: number;
  readonly proofs: ReadonlyMap<string, AskProof>;
}

/** What a look asks the system of a process. */
export interface AskProcesses {
  /** Whether the process is there; starts no program. */
  alive(pid: number): boolean;
  /** Whether it runs a session, or the system would not say; starts a program. */
  runsSession(pid: number): Promise<boolean>;
}

/** The asks whose tabs still run, in the order given, with the proof of each that names a process. */
export interface ProvenAsks {
  readonly live: readonly AskingTab[];
  readonly proofs: ReadonlyMap<string, AskProof>;
}

/** What a look leaves: the watch to write (undefined: as it is), the asks that ended, and when to look again. */
export interface AskWatchStep {
  readonly write: AskWatch | undefined;
  readonly ended: readonly string[];
  readonly recheckAt: number | null;
}

const NO_WATCH: AskWatch = { holder: null, until: 0, proofs: new Map() };

function proofOf(watch: AskWatch, need: AskingTab): AskProof | undefined {
  const proof = watch.proofs.get(need.session);
  return proof !== undefined && proof.pid === need.pid && proof.since === need.since ? proof : undefined;
}

/**
 * Which of `asking` still run. An ask with no process recorded is kept, since nothing tells it ended, and `own`, the
 * looking tab's, runs as it looks. An ask with no proof yet is proved by its own beginning, as a hook of that process
 * wrote it then.
 */
export async function provenAsks(asking: readonly AskingTab[], watch: AskWatch, own: string, processes: AskProcesses, now: number): Promise<ProvenAsks> {
  const looked = await Promise.all(
    asking.map(async (need): Promise<{ readonly need: AskingTab; readonly proof?: AskProof } | undefined> => {
      const { pid, since } = need;
      if (pid === null) {
        return { need };
      }
      if (need.session === own) {
        return { need, proof: { pid, since, provedAt: now } };
      }
      if (!processes.alive(pid)) {
        return undefined;
      }
      const provedAt = proofOf(watch, need)?.provedAt ?? Date.parse(since);
      if (provedAt <= now && now - provedAt < ASK_PROOF_MS) {
        return { need, proof: { pid, since, provedAt } };
      }
      return (await processes.runsSession(pid)) ? { need, proof: { pid, since, provedAt: now } } : undefined;
    }),
  );
  const live = looked.flatMap((each) => (each === undefined ? [] : [each]));
  return {
    live: live.map(({ need }) => need),
    proofs: new Map(live.flatMap(({ need, proof }): [string, AskProof][] => (proof === undefined ? [] : [[need.session, proof]]))),
  };
}

/**
 * The watch after the look of `own`'s tab: it takes a watch no other tab holds while it shows an ask (`shows`), and
 * lets its own go once it shows none. A tab beside a held watch looks again only after that one would have run out.
 * An ask that had a proof and runs no more is `ended`, and leaves the watch, so it is told of once.
 */
export function nextAskWatch(watch: AskWatch, asking: readonly AskingTab[], proven: ProvenAsks, own: string, shows: boolean, now: number): AskWatchStep {
  const running = new Set(proven.live.map((need) => need.session));
  const ended = asking.filter((need) => !running.has(need.session) && proofOf(watch, need) !== undefined).map((need) => need.session);
  // A time further on than a lease is a clock that was set back since: no tab holds the watch by it.
  const held = watch.holder !== null && watch.holder !== own && now < watch.until && watch.until <= now + ASK_WATCH_LEASE_MS;
  if (shows && !held) {
    return { write: { holder: own, until: now + ASK_WATCH_LEASE_MS, proofs: proven.proofs }, ended, recheckAt: now + ASKS_RECHECK_MS };
  }
  const recheckAt = shows ? watch.until + ASKS_RECHECK_MS : null;
  if (!held && watch.holder !== null) {
    return { write: { ...NO_WATCH, proofs: proven.proofs }, ended, recheckAt };
  }
  return { write: ended.length > 0 ? { ...watch, proofs: proven.proofs } : undefined, ended, recheckAt };
}

/**
 * The watch's file, `{"holder","until","proofs":{"<session>":{"pid","since","provedAt"}}}`, rewritten whole. It takes no
 * lock: of two tabs that take a free watch at once the later write holds it, and the other finds that at its next look.
 */
export class AskWatchStore {
  private readonly files: Files;
  private readonly path: string;

  constructor(files: Files, path: string) {
    this.files = files;
    this.path = path;
  }

  /** The watch now; one nobody holds when the file is missing or damaged. */
  async read(): Promise<AskWatch> {
    const record = parseObject((await this.files.read(this.path)) ?? '');
    const until = record === undefined ? undefined : numberField(record, 'until');
    if (record === undefined || until === undefined) {
      return NO_WATCH;
    }
    const proofs = Object.entries(recordField(record, 'proofs') ?? {}).flatMap(([session, value]): [string, AskProof][] => {
      const proof = parseProof(value);
      return proof === undefined ? [] : [[session, proof]];
    });
    return { holder: stringField(record, 'holder') ?? null, until, proofs: new Map(proofs) };
  }

  async write(watch: AskWatch): Promise<void> {
    await this.files.write(this.path, `${JSON.stringify({ ...watch, proofs: Object.fromEntries(watch.proofs) })}\n`);
  }
}

function parseProof(value: unknown): AskProof | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const pid = value['pid'];
  const since = stringField(value, 'since');
  const provedAt = numberField(value, 'provedAt');
  return isNonNegativeInteger(pid) && since !== undefined && provedAt !== undefined ? { pid, since, provedAt } : undefined;
}
