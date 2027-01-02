import type { OverlayUpdates, UpdateResult, VersionNotice } from '../overlay/update-band.ts';

/**
 * The band's notice source a spec sets: it answers `listed`, keeps each dismissal and update it was asked for, and
 * dismissing a notice takes it off the list as a real source does. Held, an update answers only once released, and so
 * do the notices once holdNotices() was called; a failure set makes the next call of that kind throw it.
 */
export class FakeOverlayUpdates implements OverlayUpdates {
  listed: VersionNotice[];
  result: UpdateResult = { ok: true };
  readonly dismissed: VersionNotice[] = [];
  readonly updated: VersionNotice[] = [];
  reads = 0;
  failNotices: Error | null = null;
  failDismiss: Error | null = null;
  failUpdate: Error | null = null;
  private held: (() => void) | null = null;
  private isHeld = false;
  private heldNotices: (() => void)[] | null = null;

  constructor(listed: readonly VersionNotice[] = []) {
    this.listed = [...listed];
  }

  hold(): void {
    this.isHeld = true;
  }

  release(): void {
    this.isHeld = false;
    this.held?.();
    this.held = null;
  }

  /** From now on, each read of the notices waits for releaseNotices(). */
  holdNotices(): void {
    this.heldNotices = [];
  }

  releaseNotices(): void {
    const held = this.heldNotices ?? [];
    this.heldNotices = null;
    for (const answer of held) {
      answer();
    }
  }

  notices(): Promise<readonly VersionNotice[]> {
    this.reads += 1;
    const failure = this.failNotices;
    this.failNotices = null;
    const held = this.heldNotices;
    if (held !== null && failure === null) {
      return new Promise((resolve) => held.push(() => resolve([...this.listed])));
    }
    return failure === null ? Promise.resolve([...this.listed]) : Promise.reject(failure);
  }

  dismiss(notice: VersionNotice): Promise<void> {
    const failure = this.failDismiss;
    this.failDismiss = null;
    if (failure !== null) {
      return Promise.reject(failure);
    }
    this.dismissed.push(notice);
    this.listed = this.listed.filter((each) => each.name !== notice.name);
    return Promise.resolve();
  }

  async update(notice: VersionNotice): Promise<UpdateResult> {
    this.updated.push(notice);
    if (this.isHeld) {
      await new Promise<void>((resolve) => {
        this.held = resolve;
      });
    }
    const failure = this.failUpdate;
    this.failUpdate = null;
    if (failure !== null) {
      throw failure;
    }
    return this.result;
  }
}
