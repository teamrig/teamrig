import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { errorCode } from '../core/guards.ts';
import type { Clock } from '../core/lock.ts';
import { charge, EMPTY_TURNS, endedAtOf, endedText, isNewerTurns, parseTurns, settle, turnsText, type OpenCharge, type TurnsState } from './class-turns.ts';
import { MARKER_NAME, MARKER_SUFFIX, markerId } from './lock-records.ts';
import type { FailedEntry } from './record-folder.ts';

/**
 * The class turns as one look found them: the turns file's text (undefined when there is none), its state once the
 * steps' ends were read, the names of the ended markers read, and the markers that could not be.
 */
export interface TurnsLook {
  readonly text: string | undefined;
  readonly state: TurnsState;
  readonly markers: readonly string[];
  readonly failed: readonly FailedEntry[];
}

export interface TurnsFilePorts {
  readonly files: Files;
  readonly clock: Clock;
}

/**
 * The class turns of one host lock's line on disk: the turns file (`<lock>.turns.json`), which only an admission writes,
 * and a marker for each step that ended since (`<lock>.ended/<id>.json`).
 */
export class TurnsFile {
  private readonly path: string;
  private readonly ended: string;
  private readonly ports: TurnsFilePorts;

  constructor(lockPath: string, ports: TurnsFilePorts) {
    this.path = `${lockPath}.turns.json`;
    this.ended = `${lockPath}.ended`;
    this.ports = ports;
  }

  /**
   * The class turns as they stand, given the ids of the steps running now (`running`: the lock's live holder and the
   * live shares), which the caller reads BEFORE this reads the ended markers: a release writes its marker before it
   * removes its lock or share, so a step that ends meanwhile is seen running or ended, never neither, which would close
   * its charge as a dead step's and drop the correction to the minutes it ran. For the same reason the step of a marker
   * that cannot be read counts as running: its charge stays open, and its marker stays, until a look can read it.
   */
  async look(running: ReadonlySet<string>): Promise<TurnsLook> {
    const { files } = this.ports;
    const text = await files.read(this.path);
    const names = (await files.list(this.ended)).filter((name) => MARKER_NAME.test(name));
    const markers: string[] = [];
    const failed: FailedEntry[] = [];
    const ended = new Map<string, number>();
    for (const name of names) {
      let marker: string | undefined;
      try {
        marker = await files.read(join(this.ended, name));
      } catch (error) {
        failed.push({ folder: this.ended, name, code: errorCode(error) ?? 'no code' });
        continue;
      }
      markers.push(name);
      const endedAt = endedAtOf(marker);
      if (endedAt !== undefined) {
        ended.set(markerId(name), endedAt);
      }
    }
    const open = new Set([...running, ...failed.map(({ name }) => markerId(name))]);
    return { text, state: settle(parseTurns(text), ended, open), markers, failed };
  }

  /**
   * Keeps, under the admit file, the class turns an admission read (`look`): with the steps' ends settled, and with
   * `step`'s charge when a step was admitted, `waiting` being the classes with a step in line, its own among them. It
   * writes the turns file when that changed it (a missing file with no turns stays missing), then removes each ended
   * marker it read that no open charge names. In that order: a step that stops between the two leaves markers whose
   * charges are closed, which the next admission removes, never counting an end twice. A turns file a newer teamrig
   * wrote is kept as it is, its markers too, for a teamrig that reads it.
   */
  async keep(look: TurnsLook, waiting: ReadonlySet<string>, step: OpenCharge | undefined): Promise<void> {
    const { files } = this.ports;
    if (isNewerTurns(look.text)) {
      return;
    }
    const next = step === undefined ? look.state : charge(look.state, step, waiting);
    const text = turnsText(next);
    if (text !== (look.text ?? turnsText(EMPTY_TURNS))) {
      await files.write(this.path, text);
    }
    const open = new Set(next.open.map(({ ticket }) => ticket));
    for (const name of look.markers.filter((marker) => !open.has(markerId(marker)))) {
      await files.remove(join(this.ended, name));
    }
  }

  /**
   * Marks the end of the step that took `id` while its class's charge in the turns file is open, so the next admission
   * corrects that charge to the minutes the step ran. Call it before the lock or share goes ({@link look} says why); a
   * step admitted with no charge (`serial`, or no request) marks nothing.
   */
  async markEnded(id: string): Promise<void> {
    const { files, clock } = this.ports;
    const name = `${id}${MARKER_SUFFIX}`;
    if (!MARKER_NAME.test(name) || !parseTurns(await files.read(this.path)).open.some(({ ticket }) => ticket === id)) {
      return;
    }
    await files.write(join(this.ended, name), endedText(new Date(clock.now()).toISOString()));
  }
}
