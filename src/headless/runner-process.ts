import type { Files } from '../core/files.ts';
import { privacyProblem, type FolderPrivacy } from '../core/folder-privacy.ts';
import { errorMessage } from '../core/guards.ts';
import type { Clock, FileLock, LockHold, LockTimings, Sleep } from '../core/lock.ts';
import { CurrentVersionReader, newerVersion } from '../kit/newer-current.ts';
import type { LocalListener } from '../serve/listener.ts';
import type { ServeRecordStore } from '../serve/record.ts';
import { removeOwnRecord, runnerRecordText } from './channel-record.ts';
import { headlessRoute } from './channel-route.ts';
import { runOrder, type HeadlessOrder, type OrderAnswer } from './orders.ts';
import type { HeadlessRunner } from './runner.ts';

/** How often the runner looks at its lock's age, the installed version and whether it still owns a session. */
export const RUNNER_PASS_MS = 2_000;

/** How often it writes its lock's time anew: three times and more within the lock's life. */
export const RUNNER_HEARTBEAT_MS = 30_000;

/** The runner's lock (TeamPaths.headlessLock): a start finds it held and leaves, so it never waits. */
export const RUNNER_LOCK_TIMINGS: LockTimings = { ttlMs: 120_000, pollMs: RUNNER_PASS_MS, waitMs: 0 };

/** How long a runner that owns no session stays, so the order it was started for finds it. */
export const RUNNER_IDLE_MS = 60_000;

/** How many looks in a row find no installed version before it counts as uninstalled: an update moves it in two steps. */
export const GONE_LOOKS = 5;

export interface RunnerProcessDeps {
  readonly kitHome: string;
  readonly folderPrivacy: FolderPrivacy;
  readonly files: Pick<Files, 'read' | 'stamp'>;
  readonly clock: Clock;
  readonly sleep: Sleep;
  /** The team's one runner lock, with RUNNER_LOCK_TIMINGS. */
  readonly lock: Pick<FileLock, 'hold'>;
  /** Makes the runner; called once, by the lock's holder alone. */
  readonly runner: () => HeadlessRunner;
  readonly listener: LocalListener;
  /** The runner's record (TeamPaths.headlessKey). */
  readonly store: ServeRecordStore;
  /** A fresh key: 32 random bytes, base64url. */
  readonly mint: () => string;
  readonly pid: number;
  /** The teamrig version this process runs. */
  readonly version: string;
  /** Aborts when the process is told to end. */
  readonly stop: AbortSignal;
  /** Starts the runner of the version now installed, apart from this process. */
  readonly startSuccessor: () => Promise<void>;
  /** Told of a failure no caller waits for. It never throws. */
  readonly report: (problem: string) => void;
}

/** Why a runner's process ended. */
export type RunnerEnd =
  /** The kit home is not the user's alone, so no key may be written there. */
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'runs-already' }
  /** It owned no session any more. */
  | { readonly kind: 'idle' }
  /** A newer teamrig is installed, and its runner was started. */
  | { readonly kind: 'superseded'; readonly version: string }
  | { readonly kind: 'uninstalled' }
  | { readonly kind: 'stopped' }
  /** Another process took its lock over, and is the one that writes the records now. */
  | { readonly kind: 'lost' }
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * The life of a team's headless runner (T7985): it takes the runner's lock, goes on in every session a former runner
 * left, then takes orders on 127.0.0.1 until it owns no session, a newer teamrig is installed, teamrig is uninstalled
 * or it is told to end. For a newer teamrig its running turns end first and its successor is started; an uninstall
 * ends its sessions in mid-turn.
 *
 * The caller ends the process as soon as this is done. After `stopped`, `lost` and `failed` programs may still run: they
 * end with the process, and the next runner reads from the records which turns were cut.
 */
export async function runHeadless(deps: RunnerProcessDeps): Promise<RunnerEnd> {
  const privacy = await deps.folderPrivacy.judge(deps.kitHome);
  if (privacy.kind !== 'private') {
    return { kind: 'refused', reason: `${privacyProblem(privacy)}, and the runner of sessions with no tab keeps its key there` };
  }
  const hold = await deps.lock.hold();
  if (hold === undefined) {
    return { kind: 'runs-already' };
  }
  let end: RunnerEnd;
  try {
    end = await new RunnerLife(deps, hold).run();
  } catch (error) {
    end = { kind: 'failed', reason: errorMessage(error) };
  } finally {
    await hold.release();
  }
  if (end.kind === 'superseded') {
    // Only now: the successor would find the lock held and leave.
    await startSuccessor(deps);
  }
  return end;
}

async function startSuccessor(deps: RunnerProcessDeps): Promise<void> {
  try {
    await deps.startSuccessor();
  } catch (error) {
    deps.report(`the newer runner could not be started, so the sessions wait for the next start: ${errorMessage(error)}`);
  }
}

/** One runner's life while it holds the lock. */
class RunnerLife {
  private readonly deps: RunnerProcessDeps;
  private readonly hold: LockHold;
  private readonly runner: HeadlessRunner;
  /** When the lock's time was last written. */
  private keptAt: number;
  /** Whether the last try to write it failed, so a failure is told once and not at every look. */
  private keepFailed = false;
  private ordersRunning = 0;
  private closed = false;

  constructor(deps: RunnerProcessDeps, hold: LockHold) {
    this.deps = deps;
    this.hold = hold;
    this.runner = deps.runner();
    this.keptAt = deps.clock.now();
  }

  async run(): Promise<RunnerEnd> {
    const { listener, store, mint, pid, version, report } = this.deps;
    const cut = await this.during(this.runner.resume());
    if (cut !== undefined) {
      return cut;
    }
    const key = mint();
    const listening = await listener.listen(0, headlessRoute({ key, run: (order) => this.take(order), report }));
    try {
      await store.writePrivate(runnerRecordText({ port: listening.port, pid, version, key }));
      return await this.untilEnd();
    } finally {
      await listening.close();
      await removeOwnRecord(store, key);
    }
  }

  /** Runs one order; refused once the runner decided to end, so none is taken and then lost. */
  private async take(order: HeadlessOrder): Promise<OrderAnswer> {
    if (this.closed) {
      return { kind: 'refused', reason: 'the runner had no session left and is ending; give the order again in a moment' };
    }
    this.ordersRunning += 1;
    try {
      return await runOrder(this.runner, order);
    } finally {
      this.ordersRunning -= 1;
    }
  }

  private async untilEnd(): Promise<RunnerEnd> {
    const { clock, files, kitHome, sleep, version } = this.deps;
    const current = new CurrentVersionReader(files, kitHome);
    const atStart = await current.version();
    let goneLooks = 0;
    let busyAt = clock.now();
    for (;;) {
      await sleep(RUNNER_PASS_MS);
      const cut = await this.look();
      if (cut !== undefined) {
        return cut;
      }
      const installed = await current.version();
      const newer = installed === atStart ? undefined : newerVersion(installed, version);
      if (newer !== undefined) {
        return (await this.during(this.runner.retire())) ?? { kind: 'superseded', version: newer };
      }
      goneLooks = atStart !== undefined && installed === undefined ? goneLooks + 1 : 0;
      if (goneLooks >= GONE_LOOKS) {
        return (await this.during(this.stopAll())) ?? { kind: 'uninstalled' };
      }
      if (this.runner.sessions.length > 0 || this.ordersRunning > 0) {
        busyAt = clock.now();
      } else if (clock.now() - busyAt >= RUNNER_IDLE_MS) {
        this.closed = true;
        return { kind: 'idle' };
      }
    }
  }

  /** Waits for `task` and keeps the lock meanwhile; the end that cut the wait short, if one did. */
  private async during(task: Promise<void>): Promise<RunnerEnd | undefined> {
    const done = task.then(() => true);
    for (;;) {
      if (await Promise.race([done, this.deps.sleep(RUNNER_PASS_MS).then(() => false)])) {
        return undefined;
      }
      const cut = await this.look();
      if (cut !== undefined) {
        return cut;
      }
    }
  }

  /** The end the process was told of, or the loss of its lock; undefined when it goes on. */
  private async look(): Promise<RunnerEnd | undefined> {
    if (this.deps.stop.aborted) {
      return { kind: 'stopped' };
    }
    return (await this.keepLock()) ? undefined : { kind: 'lost' };
  }

  /** Writes the lock's time anew when it is due; false once the lock is no longer this runner's. */
  private async keepLock(): Promise<boolean> {
    const now = this.deps.clock.now();
    if (now - this.keptAt < RUNNER_HEARTBEAT_MS) {
      return true;
    }
    try {
      if (!(await this.hold.refresh())) {
        return false;
      }
      this.keptAt = now;
      this.keepFailed = false;
      return true;
    } catch (error) {
      if (!this.keepFailed) {
        this.keepFailed = true;
        this.deps.report(`the runner's lock could not be kept: ${errorMessage(error)}`);
      }
      // Past its life any start may take the lock over, so this runner writes no more.
      return now - this.keptAt < RUNNER_LOCK_TIMINGS.ttlMs;
    }
  }

  /** Ends every session for good, in mid-turn too. */
  private async stopAll(): Promise<void> {
    const stopped = this.runner.sessions.map(async (id) => {
      try {
        await this.runner.stop(id);
      } catch (error) {
        this.deps.report(`session ${id} did not stop: ${errorMessage(error)}`);
      }
    });
    await Promise.all(stopped);
  }
}
