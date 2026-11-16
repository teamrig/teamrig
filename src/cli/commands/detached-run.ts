import { formatRunRecord, RUN_RECORD_FORMAT, type DetachedCommand, type DetachedRunRecord, type LedgerStep } from '../../delivery/detached-runs.ts';
import { DETACHED_RUN_ID } from '../../delivery/ledger.ts';
import { PARKED_FORMAT } from '../../delivery/parked.ts';
import type { HostLock } from '../../delivery/host-lock.ts';
import { detachedDirOf, detachedLogOf } from '../../delivery/places.ts';
import type { StarterWatching } from '../../delivery/starter-watch.ts';
import type { KitConfig } from '../../config/types.ts';
import { parkedEnvOf } from '../../core/child-env.ts';
import { errorMessage } from '../../core/guards.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { postLine } from '../../inbox/inbox.ts';
import { UsageError, type ParsedArgs } from '../args.ts';
import type { Say } from '../delivery-ports.ts';
import { childEnvOf } from '../host.ts';
import type { Kit } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { postUrgentLine } from '../urgent-line.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import { parkStep } from './queue-dispatch.ts';

/** Who hears of a step besides its shell: a detached run's session, which no shell waits for; nobody otherwise. */
export interface Reporting {
  /** The step got its turn and starts now. */
  started(): Promise<void>;
  /** Its start record is in the ledger, and the step runs now. */
  opened(step: LedgerStep): Promise<void>;
  /** The step ended, or never ran, as `last` says. */
  ended(last: string): Promise<void>;
}

export const UNREPORTED: Reporting = { started: async () => undefined, opened: async () => undefined, ended: async () => undefined };


/** A detached run (`--detached-run`) as `--detach` started it: its command, id, session, label and log. */
export interface DetachedRun {
  readonly command: DetachedCommand;
  readonly id: string;
  readonly session: string;
  readonly what: string;
  readonly log: string;
}

/** Writes the detached run's record; a record that cannot be written is said in the log, never failing the step. */
async function keepRunRecord(runtime: CliRuntime, say: Say, path: string, record: DetachedRunRecord): Promise<void> {
  try {
    await runtime.files.write(path, formatRunRecord(record));
  } catch (error) {
    say(`its run record was not written, so a death of this run goes untold: ${errorMessage(error)}`);
  }
}

/**
 * A detached run's session hears in its inbox when its step starts, and, with a wake, when it ends or is refused, since
 * no shell waits for its last line; a line that cannot be posted is said in the log, never failing the step. The run
 * keeps its record (detached-runs.ts) from now until its end line, so a sweep tells its session if it dies before
 * then, and with its step's start record once that is in the ledger, so the sweep closes it too (T2942); it logs its
 * pid, so a death can be traced to what ended it.
 */
export async function detachedReporting(runtime: CliRuntime, kit: Kit, config: KitConfig, say: Say, run: DetachedRun & { readonly record: string }): Promise<Reporting> {
  const { command, id, session, what, log, record: recordPath } = run;
  const record: DetachedRunRecord = { v: RUN_RECORD_FORMAT, command, id, team: kit.paths.team, session, what, log, pid: runtime.pid, startedAt: new Date(runtime.clock.now()).toISOString() };
  say(`detached run ${id}: pid ${runtime.pid}`);
  await keepRunRecord(runtime, say, recordPath, record);
  let running = record;
  return {
    started: async () => {
      running = { ...record, runningAt: new Date(runtime.clock.now()).toISOString() };
      await keepRunRecord(runtime, say, recordPath, running);
      const text = `${command} ${id} started: ${what}; log ${log}`;
      let problem: string | undefined;
      try {
        problem = await postLine(inboxDepsOf(runtime, kit.paths).inboxes, new SecretScanner(config.register.secretPatterns), { to: session, from: session, text, now: new Date(runtime.clock.now()) });
      } catch (error) {
        problem = errorMessage(error);
      }
      if (problem !== undefined) {
        say(`its start line was not posted to ${session}'s inbox: ${problem}`);
      }
    },
    opened: async (step) => {
      await keepRunRecord(runtime, say, recordPath, { ...running, step });
    },
    ended: async (last) => {
      // Removed before the line: of this run and a sweep, only the one whose removal takes the record reports a death.
      try {
        await runtime.files.remove(recordPath);
      } catch (error) {
        say(`its run record was not removed: ${errorMessage(error)}`);
      }
      const problem = await postUrgentLine(runtime, kit, config, { to: session, from: session, text: `${command} ${id} ended: ${what}: ${last}; log ${log}` });
      if (problem !== undefined) {
        say(`its end line was not posted to ${session}'s inbox: ${problem}`);
      }
    },
  };
}

/** The host lock as a command that takes it itself (`teamrig merge`) uses it. */
export type TurnLock = Pick<HostLock, 'acquire' | 'release'>;

/**
 * `lock`, telling `reporting` the run started the first time it takes the lock: a command that waits in the lock's line
 * inside its own flow (`teamrig merge`) starts when it gets its turn, as a queued step does.
 */
export function startedOnTurn(lock: TurnLock, reporting: Reporting): TurnLock {
  let told = false;
  return {
    acquire: async (...asked) => {
      const taking = await lock.acquire(...asked);
      if (taking.kind === 'taken' && !told) {
        told = true;
        await reporting.started();
      }
      return taking;
    },
    release: (held) => lock.release(held),
  };
}

/** A detached run has no shell to watch: `--detach`'s returned at once, so nothing stops it but its time limit. */
export function unwatched(): StarterWatching {
  return { starters: [], stop: new AbortController().signal, ended: () => undefined, tabAlive: () => false, close: () => undefined };
}

/** The id `--detach` gives its run: the UTC second it started and the caller's process id, so two starts differ. */
export function detachedIdOf(now: number, pid: number): string {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `${stamp}-${pid}`;
}

/** `--detached-run`: the id of the run `--detach` started; set only by it. */
export function detachedRunIdOf(args: ParsedArgs): string | undefined {
  const id = args.flags.get('detached-run');
  if (id !== undefined && !DETACHED_RUN_ID.test(id)) {
    throw new UsageError('--detached-run is set by --detach: run the step with --detach');
  }
  return id;
}

/** Where a detached run goes: its team, the detached folder its step is parked in and its log. */
export interface DetachedPlaces {
  readonly team: string;
  readonly dir: string;
  readonly log: string;
}

/** The detached places of run `id` of the team `kit`. */
export function detachedPlacesOf(kit: Kit, config: KitConfig, id: string): DetachedPlaces {
  return { team: kit.paths.team, dir: detachedDirOf(config.delivery, kit.paths), log: detachedLogOf(config.delivery, kit.paths, id) };
}

/** A detached run to park: its id, session and label, and the teamrig arguments its run is (`queue --detached-run ...`). */
export interface ParkedRun {
  readonly id: string;
  readonly session: string;
  readonly what: string;
  readonly argv: readonly string[];
}

/**
 * Parks this run for the host's dispatcher (`queue --dispatch`, T4093), which runs its `argv` as a detached run that
 * outlives this command and its shell, its output and its lines in its log, then prints QUEUED: a step longer than a
 * Bash tool's wait no longer holds one open, nor dies with the shell Claude Code's reaper ends, and while it waits for
 * its turn it holds a file, not a node process. Only allow-listed variables go on disk (`parkedEnvOf`), so no secret
 * does: the rest, credentials too, the run gets from the dispatcher's environment.
 */
export async function startDetached(runtime: CliRuntime, places: DetachedPlaces, run: ParkedRun): Promise<ExitCode> {
  const { id, session, what, argv } = run;
  await parkStep(runtime, places.dir, {
    v: PARKED_FORMAT,
    id,
    team: places.team,
    session,
    what,
    log: places.log,
    argv: [...argv],
    cwd: runtime.cwd,
    env: parkedEnvOf(runtime.env, childEnvOf(runtime).parked),
    parkedAt: new Date(runtime.clock.now()).toISOString(),
  });
  runtime.out.stdout(`QUEUED ${id}: ${what} runs detached; log ${places.log}; ${session}'s inbox gets a line when it starts and when it ends`);
  return EXIT.ok;
}
