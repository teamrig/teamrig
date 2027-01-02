import type { WaitToastConfig } from '../config/types.ts';
import { clipEnd } from '../core/clip.ts';
import { KIT_NAME } from '../core/home.ts';
import type { LockTimings } from '../core/lock.ts';
import { MS_PER_MINUTE } from '../core/time.ts';
import type { TimeZone } from '../core/zone.ts';
import { holderText, type LockWait, type LockWaiter, type WaitedLook, type WaitNotice } from '../delivery/host-lock.ts';
import { minutesText } from '../delivery/schedule.ts';
import { waitToastLockPath, waitToastPath, WaitToastStore } from '../delivery/wait-toast.ts';
import { showNotice, type OsNotice } from '../meeting/notify.ts';
import type { LineConfig } from './delivery-ports.ts';
import { fileLockOf } from './file-locks.ts';
import type { Kit } from './kit.ts';
import { lineConfigOf } from './line-admission.ts';
import type { CliRuntime } from './runtime.ts';

/** A busy lock means another step is claiming this toast, so a step never waits for it: it asks again at its next look. */
const CLAIM_LOCK: LockTimings = { ttlMs: 10_000, pollMs: 50, waitMs: 0 };

/** How long a config read serves: a step polls every two seconds, and a changed key may take a minute to reach it. */
const CONFIG_SERVES_MS = MS_PER_MINUTE;

const PURPOSE_MAX = 60;
const HOLDER_MAX = 120;

/**
 * What the toast says of `line`, the steps waiting on this machine, as of `now`: how many, the one that waits longest,
 * and how to see the line or leave it; what the line waits on comes last, as an OS cuts a long text at its end.
 * Undefined for an empty line.
 */
export function waitNoticeText(line: readonly LockWaiter[], holder: LockWait, now: number, zone: TimeZone): OsNotice | undefined {
  const [first, ...others] = line;
  if (first === undefined) {
    return undefined;
  }
  const longest = others.reduce((oldest, waiter) => (Date.parse(waiter.arrivedAt) < Date.parse(oldest.arrivedAt) ? waiter : oldest), first);
  const waited = minutesText(Math.max(0, Math.floor((now - Date.parse(longest.arrivedAt)) / MS_PER_MINUTE)));
  const title = line.length === 1 ? `${KIT_NAME}: 1 step waits for this machine` : `${KIT_NAME}: ${line.length} steps wait for this machine`;
  const text = [
    `Longest: ${longest.session} (${clipEnd(longest.purpose, PURPOSE_MAX)}), ${waited}.`,
    `See the line: ${KIT_NAME} pipeline. Take a step out: ${KIT_NAME} withdraw --session ${longest.session} --what "<text>".`,
    `Waiting on ${clipEnd(holderText(holder, zone), HOLDER_MAX)}`,
  ].join(' ');
  return { title, text };
}

/**
 * Tells the person, by one OS notice for the whole host, that steps still wait for it (T4594), as
 * `delivery.queue.waitToast` of the config that orders the line says ({@link lineConfigOf}): every team's steps wait in
 * the one line, so its root's keys decide for all. The config is read again each minute, so turning the toast off
 * reaches the steps already waiting; one that does not load keeps the last read.
 */
class HostWaitNotice implements WaitNotice {
  private readonly runtime: CliRuntime;
  private readonly store: WaitToastStore;
  private readonly reload: () => Promise<LineConfig | undefined>;
  private readonly zone: TimeZone;
  private config: WaitToastConfig;
  private readAt: number | undefined;

  constructor(runtime: CliRuntime, store: WaitToastStore, launched: WaitToastConfig, reload: () => Promise<LineConfig | undefined>, zone: TimeZone) {
    this.runtime = runtime;
    this.store = store;
    this.config = launched;
    this.reload = reload;
    this.zone = zone;
  }

  async look({ holder, since, line }: WaitedLook): Promise<void> {
    const { clock, processes, platform, env, cwd } = this.runtime;
    await this.refresh(clock.now());
    if (!(await this.store.claim(clock.now(), since, this.config))) {
      return;
    }
    const notice = waitNoticeText(await line(), holder, clock.now(), this.zone);
    if (notice !== undefined) {
      await showNotice(processes, platform, notice, env, cwd);
    }
  }

  private async refresh(now: number): Promise<void> {
    if (this.readAt !== undefined && now - this.readAt < CONFIG_SERVES_MS) {
      return;
    }
    this.readAt = now;
    this.config = (await this.reload())?.delivery.queue.waitToast ?? this.config;
  }
}

/** The wait notice of a step of `kit`'s team that waits for the host lock at `lockPath`, from `config`'s keys at launch. */
export function waitNoticeOf(runtime: CliRuntime, kit: Kit, config: LineConfig, lockPath: string, zone: TimeZone): WaitNotice {
  const store = new WaitToastStore(runtime.files, waitToastPath(lockPath), fileLockOf(runtime, waitToastLockPath(lockPath), CLAIM_LOCK));
  return new HostWaitNotice(runtime, store, config.delivery.queue.waitToast, () => lineConfigOf(runtime, kit), zone);
}
