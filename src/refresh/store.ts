import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import type { TeamPaths } from '../core/home.ts';
import { writableObject } from '../core/jsonl.ts';
import { formatCarriedJobs, parseCarriedJobs, type CarriedJobs } from './carry.ts';
import { formatRestartHold, holdAlive, parseRestartHold, type RestartHold } from './helper-hold.ts';
import { RestartLog } from './restart-log.ts';
import {
  formatParkedRestart,
  formatRefreshRequest,
  formatRefreshState,
  formatRestartCancel,
  formatRestartRequest,
  parseParkedRestart,
  parseRefreshRequest,
  parseRefreshState,
  parseRefreshWindow,
  parseRestartCancel,
  parseRestartRequest,
  REFRESH_STATE_FORMAT,
  type ParkedRestart,
  type RefreshRequest,
  type RefreshState,
  type RefreshWindow,
  type RestartCancel,
  type RestartRequest,
} from './state.ts';

/**
 * Each session's refresh files. The state (`<id>.json`) is written only by the session itself, from
 * its commands and hooks; the lead's request (`<id>.request.json`) is a file of its own, so neither
 * write ever overwrites the other's; so is the automatic restart (`<id>.restart.json`), which the
 * session's hooks, its restart and `teamrig launch` share, and the restart held back until work comes
 * (`<id>.parked.json`), which its Stop hook writes and its wake check arms; what cancelled a pending restart
 * (`<id>.cancel.json`) is written by its prompt hook for the restart's runner to log; a runner that the session's
 * helpers hold says in `<id>.hold.json` that it still runs. The jobs a /clear left live in the session's process
 * (`<id>.carried.json`) are written by its SessionStart hook. A late take of the refresh holds
 * `<id>.late-take-<ms>.json` while it runs (`late-take.ts`). Ids are session ids, checked by the roster, so they
 * are safe in a path.
 */
export class RefreshStore {
  private readonly files: Files;
  private readonly paths: Pick<TeamPaths, 'refresh' | 'handover'>;

  constructor(files: Files, paths: Pick<TeamPaths, 'refresh' | 'handover'>) {
    this.files = files;
    this.paths = paths;
  }

  /**
   * The folder holding the session's handover and no other session's file, nor its `.owner.md`: the one handover
   * folder a write-limited start may be granted (T6381 R1).
   */
  handoverFolder(id: string): string {
    return join(this.paths.handover, id);
  }

  /** Where the session writes its handover before a refresh. */
  handoverPath(id: string): string {
    return join(this.handoverFolder(id), `${id}.md`);
  }

  /**
   * Moves the handover a teamrig before T6412 wrote straight in the handover folder into the session's own folder,
   * so a session refreshed, closed or retired before the upgrade still starts on it. Nothing when there is none, or
   * the session's folder already holds one, which is newer. Of two starts moving it at once, the one that finds it
   * gone does nothing.
   */
  async adoptOlderHandover(id: string): Promise<void> {
    const path = this.handoverPath(id);
    if ((await this.files.size(path)) !== undefined) {
      return;
    }
    try {
      await this.files.move(this.olderHandoverPath(id), path);
    } catch (error) {
      if ((await this.files.size(path)) === undefined) {
        throw error;
      }
    }
  }

  /**
   * The session's handover folder, made now with any older handover moved in, for a start that grants it as a write
   * root: a sandbox grants a folder that is there, so the session can write its handover from its first turn.
   */
  async writableHandoverFolder(id: string): Promise<string> {
    await this.adoptOlderHandover(id);
    const folder = this.handoverFolder(id);
    await this.files.makeFolder(folder);
    return folder;
  }

  /**
   * Where a handover a record names is now: a retire before T6412 recorded the older path, so its handover is moved
   * into the session's folder and that path given; any other path as recorded.
   */
  async handoverNow(id: string, recorded: string): Promise<string> {
    if (recorded !== this.olderHandoverPath(id)) {
      return recorded;
    }
    await this.adoptOlderHandover(id);
    return this.handoverPath(id);
  }

  /** Where a fresh start finds what the owner typed in the session its refresh replaced (owner-turns.ts). */
  ownerTurnsPath(id: string): string {
    return join(this.paths.handover, `${id}.owner.md`);
  }

  /**
   * Where a late take (`late-take.ts`) leaves the rest of the start note its SessionStart hook could not give, for its
   * one-line wake to name: a wake goes out as an inbox line too, which holds no line breaks.
   */
  lateNotePath(id: string): string {
    return join(this.paths.handover, `${id}.start.md`);
  }

  async setLateNote(id: string, lines: readonly string[]): Promise<void> {
    await this.files.write(this.lateNotePath(id), `${lines.join('\n')}\n`);
  }

  /**
   * Where the handover of a session whose refresh is ready is: a start of the session takes it then, so its reopen
   * starts fresh on it (T2354) and the idle pass may close it even when its context is too big to resume (T1248).
   * Undefined in any other phase.
   */
  async readyHandover(id: string): Promise<string | undefined> {
    if ((await this.state(id))?.phase !== 'ready') {
      return undefined;
    }
    await this.adoptOlderHandover(id);
    return this.handoverPath(id);
  }

  /** The handover's text; undefined when the session has not written one. */
  async handover(id: string): Promise<string | undefined> {
    await this.adoptOlderHandover(id);
    return this.files.read(this.handoverPath(id));
  }

  /**
   * The handover as it lies, for a command that only reads: its text and the file holding it, an older one read where
   * a teamrig before T6412 left it, never moved. Undefined when the session has not written one.
   */
  async peekHandover(id: string): Promise<{ readonly path: string; readonly text: string } | undefined> {
    for (const path of [this.handoverPath(id), this.olderHandoverPath(id)]) {
      const text = await this.files.read(path);
      if (text !== undefined) {
        return { path, text };
      }
    }
    return undefined;
  }

  /** The session's state; undefined when it has none, or the file is damaged or from another format. */
  async state(id: string): Promise<RefreshState | undefined> {
    const text = await this.files.read(this.statePath(id));
    return text === undefined ? undefined : parseRefreshState(text);
  }

  /**
   * Writes the session's state, keeping the window fields the file holds: a phase change says nothing of the window.
   * Throws NewerDataError when a newer teamrig wrote the file: an older one never overwrites what it cannot read.
   */
  async setState(id: string, state: RefreshState): Promise<void> {
    const path = this.statePath(id);
    const text = await this.files.read(path);
    writableObject(path, text, REFRESH_STATE_FORMAT);
    await this.files.write(path, formatRefreshState(state, text === undefined ? {} : parseRefreshWindow(text)));
  }

  /**
   * What the session's state file keeps of the context window of its tab on `hostSession`: none when it has no file or
   * the file holds none. A window another tab of the session reported is left out, so it counts as unreported here.
   */
  async window(id: string, hostSession: string | undefined): Promise<RefreshWindow> {
    const text = await this.files.read(this.statePath(id));
    const { window, windowHostSession, ...kept } = text === undefined ? {} : parseRefreshWindow(text);
    return window === undefined || windowHostSession === undefined || windowHostSession !== hostSession ? kept : { window, windowHostSession, ...kept };
  }

  /**
   * Writes the window fields given over the file's, keeping its state; throws NewerDataError as `setState` does. Both
   * read, merge and write with no lock, so of two hooks writing at one moment the later drops the other's field, which
   * heals itself at the next tick.
   */
  async setWindow(id: string, window: RefreshWindow): Promise<void> {
    const path = this.statePath(id);
    const text = await this.files.read(path);
    writableObject(path, text, REFRESH_STATE_FORMAT);
    const state = text === undefined ? undefined : parseRefreshState(text);
    await this.files.write(path, formatRefreshState(state, { ...(text === undefined ? {} : parseRefreshWindow(text)), ...window }));
  }

  async request(id: string): Promise<RefreshRequest | undefined> {
    const text = await this.files.read(this.requestPath(id));
    return text === undefined ? undefined : parseRefreshRequest(text);
  }

  setRequest(id: string, request: RefreshRequest): Promise<void> {
    return this.files.write(this.requestPath(id), formatRefreshRequest(request));
  }

  async clearRequest(id: string): Promise<void> {
    await this.files.remove(this.requestPath(id));
  }

  /** The team's restart log, beside the restart requests. */
  restartLog(): RestartLog {
    return new RestartLog(this.files, this.paths);
  }

  async restart(id: string): Promise<RestartRequest | undefined> {
    const text = await this.files.read(this.restartPath(id));
    return text === undefined ? undefined : parseRestartRequest(text);
  }

  setRestart(id: string, request: RestartRequest): Promise<void> {
    return this.files.write(this.restartPath(id), formatRestartRequest(request));
  }

  async clearRestart(id: string): Promise<void> {
    await this.files.remove(this.restartPath(id));
  }

  /** Records what cancelled the pending restart, for its runner to log (#706). */
  async setCancel(id: string, cancel: RestartCancel): Promise<void> {
    await this.files.write(this.cancelPath(id), formatRestartCancel(cancel));
  }

  /**
   * What cancelled the session's restart request of `at`, removed as it is read; undefined when nothing was recorded for
   * it. A record of another request stays for that request's runner (an old runner still waiting must not spend the
   * record of the request that replaced its own); a damaged one is removed.
   */
  async takeCancel(id: string, at: string): Promise<RestartCancel | undefined> {
    const text = await this.files.read(this.cancelPath(id));
    if (text === undefined) {
      return undefined;
    }
    const cancel = parseRestartCancel(text);
    if (cancel !== undefined && cancel.at !== at) {
      return undefined;
    }
    await this.files.remove(this.cancelPath(id));
    return cancel;
  }

  /** What a restart held by the session's helpers says of itself; undefined when none, or the file is damaged. */
  async hold(id: string): Promise<RestartHold | undefined> {
    const text = await this.files.read(this.holdPath(id));
    return text === undefined ? undefined : parseRestartHold(text);
  }

  /** Whether the restart asked `at` still runs by its hold record (`holdAlive`). */
  async heldRestartAlive(id: string, at: string, now: number): Promise<boolean> {
    return holdAlive(await this.hold(id), await this.files.modifiedAt(this.holdPath(id)), at, now);
  }

  setHold(id: string, hold: RestartHold): Promise<void> {
    return this.files.write(this.holdPath(id), formatRestartHold(hold));
  }

  async clearHold(id: string): Promise<void> {
    await this.files.remove(this.holdPath(id));
  }

  /** The restart held back until work comes; undefined when none, or the file is damaged. */
  async parked(id: string): Promise<ParkedRestart | undefined> {
    const text = await this.files.read(this.parkedPath(id));
    return text === undefined ? undefined : parseParkedRestart(text);
  }

  setParked(id: string, parked: ParkedRestart): Promise<void> {
    return this.files.write(this.parkedPath(id), formatParkedRestart(parked));
  }

  async clearParked(id: string): Promise<void> {
    await this.files.remove(this.parkedPath(id));
  }

  /** The jobs the last /clear left live in the session's process; undefined when none, or the file is damaged. */
  async carried(id: string): Promise<CarriedJobs | undefined> {
    const text = await this.files.read(this.carriedPath(id));
    return text === undefined ? undefined : parseCarriedJobs(text);
  }

  setCarried(id: string, jobs: CarriedJobs): Promise<void> {
    return this.files.write(this.carriedPath(id), formatCarriedJobs(jobs));
  }

  async clearCarried(id: string): Promise<void> {
    await this.files.remove(this.carriedPath(id));
  }

  /**
   * Claims the late take of the refresh made ready at `readyAt` (`late-take.ts`): true for the one caller that created
   * the claim. The claim's name holds that time, so a claim a stopped taker left blocks only that refresh's late take.
   */
  claimLateTake(id: string, readyAt: string): Promise<boolean> {
    return this.files.createExclusive(this.lateTakePath(id, readyAt), `${readyAt}\n`);
  }

  async releaseLateTake(id: string, readyAt: string): Promise<void> {
    await this.files.remove(this.lateTakePath(id, readyAt));
  }

  private lateTakePath(id: string, readyAt: string): string {
    return join(this.paths.refresh, `${id}.late-take-${Date.parse(readyAt)}.json`);
  }

  /** Where a teamrig before T6412 wrote the session's handover: straight in the handover folder. */
  private olderHandoverPath(id: string): string {
    return join(this.paths.handover, `${id}.md`);
  }

  private statePath(id: string): string {
    return join(this.paths.refresh, `${id}.json`);
  }

  private requestPath(id: string): string {
    return join(this.paths.refresh, `${id}.request.json`);
  }

  private restartPath(id: string): string {
    return join(this.paths.refresh, `${id}.restart.json`);
  }

  private cancelPath(id: string): string {
    return join(this.paths.refresh, `${id}.cancel.json`);
  }

  private holdPath(id: string): string {
    return join(this.paths.refresh, `${id}.hold.json`);
  }

  private parkedPath(id: string): string {
    return join(this.paths.refresh, `${id}.parked.json`);
  }

  private carriedPath(id: string): string {
    return join(this.paths.refresh, `${id}.carried.json`);
  }
}
