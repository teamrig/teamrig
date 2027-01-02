import { join } from 'node:path';
import { isRecord } from '../core/guards.ts';
import type { Files } from '../core/files.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { parseObject, VERSION_FIELD } from '../core/jsonl.ts';
import type { Clock } from '../core/lock.ts';
import type { AdmitFile } from './admit-file.ts';
import { LIGHT_START, type CpuReading, type StartCeiling } from './cpu-ceiling.ts';

/**
 * How long a release waits to be used. The tab looks at its files every few seconds and asks at once; one that was
 * closed, or runs a turn by then, leaves the release unused, and its next wake asks for room anew.
 */
export const RELEASE_LASTS_MS = 3 * 60_000;

const FORMAT = 1;

/** The session a wake is for. */
export interface WakeOf {
  readonly team: string;
  readonly session: string;
}

/** A place in the order of starts: the lower `urgency` (a task's priority) first, then the older `since`, epoch ms. */
export interface StartPlace {
  readonly urgency: number;
  readonly since: number;
}

/** A wake held for the host's CPU, `id` naming the hold, so a release left from an earlier one frees nothing. */
interface HeldWake extends WakeOf, StartPlace {
  readonly id: string;
}

/** Whether a wake may start: `held` until a release frees it, `busy` while another start is being admitted. */
export type WakeStart = 'go' | 'held' | 'busy';

export interface HeldWakesPorts {
  readonly files: Files;
  readonly clock: Clock;
  readonly ceiling: StartCeiling;
  /** The host's admit file, which every start is admitted under. */
  readonly admit: AdmitFile;
  newId(): string;
}

/** `<team>.<session>.json`: neither id holds a dot, so no two sessions of the host's teams share a name. */
function wakeNamed(name: string): WakeOf | undefined {
  const [team = '', session = '', end, ...rest] = name.split('.');
  return end === 'json' && rest.length === 0 && ID_PATTERN.test(team) && ID_PATTERN.test(session) ? { team, session } : undefined;
}

/** Whether the start at `a` goes before the one at `b`. */
export function isBefore(a: StartPlace, b: StartPlace): boolean {
  return a.urgency < b.urgency || (a.urgency === b.urgency && a.since < b.since);
}

/**
 * The wakes of open tabs held while the host has no CPU room (T8427), shared by every team on the host, in
 * `<lock>.held-wakes`. A held wake is one file and no process: its tab watches its release file, which whoever next
 * reads the host's CPU writes once there is room, the most urgent wake first. That is another wake, a queued step about
 * to start, or the idle pass; with none of them, the tab's own next look asks again.
 *
 * The files only order and time starts. The session and team come from a file's name, never from what it says, and a
 * release answers the CPU question alone: the wake is decided again from the register as it reads then.
 */
export class HeldWakes {
  private readonly folder: string;
  private readonly ports: HeldWakesPorts;

  constructor(lockPath: string, ports: HeldWakesPorts) {
    this.folder = `${lockPath}.held-wakes`;
    this.ports = ports;
  }

  /**
   * The file whose change tells the tab its wake is released. It is watched held or not, and only a release writes it,
   * so a hold by itself makes the tab ask nothing more.
   */
  releaseFileOf({ team, session }: WakeOf): string {
    return join(this.folder, `${team}.${session}.go`);
  }

  /** Whether the wake of `urgency` may start now; one that may not is held from here on. Reads the CPU, so ask only with a wake to start. */
  async start(wake: WakeOf, urgency: number): Promise<WakeStart> {
    const { ceiling, clock, files, newId } = this.ports;
    if (ceiling.off) {
      return 'go';
    }
    const held = await this.read(wake);
    const release = held === undefined ? undefined : await this.releaseOf(held);
    if (release === 'fresh') {
      await files.remove(this.fileOf(wake));
      return 'go';
    }
    const reading = await ceiling.measure();
    // A wake held before keeps its place, as does its hold, so a release written meanwhile still frees it.
    const mine: HeldWake = { ...wake, urgency, since: held?.since ?? clock.now(), id: held === undefined || release === 'unused' ? newId() : held.id };
    const answer = await this.underAdmit(mine.id, async () => {
      if (await this.releaseAhead(reading, mine, mine)) {
        if ((await ceiling.admit(reading, LIGHT_START)).kind === 'room') {
          await files.remove(this.fileOf(wake));
          return 'go';
        }
      }
      await files.write(this.fileOf(wake), JSON.stringify({ [VERSION_FIELD]: FORMAT, id: mine.id, urgency, since: mine.since }));
      return 'held';
    });
    return answer ?? 'busy';
  }

  /** The session has nothing left to wake for: its hold ends, so no release is spent on it. */
  async drop(wake: WakeOf): Promise<void> {
    await this.ports.files.remove(this.fileOf(wake));
  }

  /** The places of the wakes held and not released, first to go first; none with the ceiling off, which holds none. */
  async places(): Promise<readonly StartPlace[]> {
    return this.ports.ceiling.off ? [] : this.waiting();
  }

  /** Releases the held wakes the host has room for; reads no CPU with none held. */
  async release(): Promise<void> {
    if (this.ports.ceiling.off || (await this.waiting()).length === 0) {
      return;
    }
    const reading = await this.ports.ceiling.measure();
    await this.underAdmit('held wakes', () => this.releaseAhead(reading));
  }

  /**
   * Releases, for a caller that holds the admit file, the held wakes that go before `place` (all with none), in order,
   * while `reading` has room. False once the host is full with one of them still held.
   */
  async releaseAhead(reading: CpuReading, place?: StartPlace, but?: WakeOf): Promise<boolean> {
    for (const wake of await this.waiting()) {
      const isOwn = wake.team === but?.team && wake.session === but.session;
      if (isOwn || (place !== undefined && !isBefore(wake, place))) {
        continue;
      }
      if ((await this.ports.ceiling.admit(reading, LIGHT_START)).kind !== 'room') {
        return false;
      }
      await this.ports.files.write(this.releaseFileOf(wake), JSON.stringify({ [VERSION_FIELD]: FORMAT, id: wake.id, at: this.ports.clock.now() }));
    }
    return true;
  }

  /** The held wakes not released yet, first to go first; the file of one whose release went unused is removed. */
  private async waiting(): Promise<readonly HeldWake[]> {
    const { files } = this.ports;
    const waiting: HeldWake[] = [];
    for (const name of await files.list(this.folder)) {
      const of = wakeNamed(name);
      const wake = of === undefined ? undefined : await this.read(of);
      if (wake === undefined) {
        continue;
      }
      const release = await this.releaseOf(wake);
      if (release === 'unused') {
        await files.remove(this.fileOf(wake));
      } else if (release === 'none') {
        waiting.push(wake);
      }
    }
    return waiting.toSorted((a, b) => a.urgency - b.urgency || a.since - b.since);
  }

  private fileOf({ team, session }: WakeOf): string {
    return join(this.folder, `${team}.${session}.json`);
  }

  /** The hold of `wake`; undefined with none, and for a damaged file or one from a later moment than now. */
  private async read({ team, session }: WakeOf): Promise<HeldWake | undefined> {
    const text = await this.ports.files.read(this.fileOf({ team, session }));
    const value = text === undefined ? undefined : parseObject(text);
    if (!isRecord(value) || value[VERSION_FIELD] !== FORMAT) {
      return undefined;
    }
    const { id, urgency, since } = value;
    const isSound = typeof id === 'string' && typeof urgency === 'number' && typeof since === 'number' && since <= this.ports.clock.now();
    return isSound ? { team, session, id, urgency, since } : undefined;
  }

  /** What the release file says of `wake`'s hold: `fresh`, `unused` for too long, or `none` of this hold. */
  private async releaseOf(wake: HeldWake): Promise<'fresh' | 'unused' | 'none'> {
    const text = await this.ports.files.read(this.releaseFileOf(wake));
    const value = text === undefined ? undefined : parseObject(text);
    if (!isRecord(value) || value[VERSION_FIELD] !== FORMAT || value['id'] !== wake.id || typeof value['at'] !== 'number') {
      return 'none';
    }
    const ageMs = this.ports.clock.now() - value['at'];
    return ageMs >= 0 && ageMs <= RELEASE_LASTS_MS ? 'fresh' : 'unused';
  }

  private async underAdmit<T>(id: string, go: () => Promise<T>): Promise<T | undefined> {
    const claim = await this.ports.admit.claim(id);
    if (claim === undefined) {
      return undefined;
    }
    try {
      return await go();
    } finally {
      await this.ports.admit.release(claim);
    }
  }
}
