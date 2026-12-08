import type { PtySize } from '../overlay/pty.ts';
import type { ScreenModel, ScreenModelMaker } from '../overlay/screen.ts';

/**
 * A screen model a spec reads: it keeps what it was fed, and its redraw is a marker naming all of it, so a spec sees
 * which bytes the screen was drawn again from. Held, its writes resolve only once released, as a slow emulator's do.
 */
export class FakeScreenModel implements ScreenModel {
  /** What it was fed and holds, in order. */
  readonly fed: string[] = [];
  /** Each size it was given after it was made, in order. */
  readonly resized: PtySize[] = [];
  isDisposed = false;
  private held: (() => void)[] | null = null;
  private refusing = 0;
  private breaking = 0;

  readonly size: PtySize;

  constructor(size: PtySize) {
    this.size = size;
  }

  write(data: string): Promise<void> {
    if (this.refusing > 0) {
      this.refusing -= 1;
      return Promise.reject(new Error('the emulator refused the write'));
    }
    if (this.held === null) {
      this.fed.push(data);
      return Promise.resolve();
    }
    const held = this.held;
    return new Promise((resolve) => {
      held.push(() => {
        this.fed.push(data);
        resolve();
      });
    });
  }

  resize(size: PtySize): void {
    this.resized.push(size);
  }

  redraw(): string {
    if (this.breaking > 0) {
      this.breaking -= 1;
      throw new Error('the emulator could not draw the screen');
    }
    return FakeScreenModel.redrawOf(this.fed);
  }

  dispose(): void {
    this.isDisposed = true;
  }

  /** Refuses the next `count` writes, as an emulator that failed does, keeping nothing of them. */
  refuse(count = 1): void {
    this.refusing = count;
  }

  /** Throws on the next `count` redraws, as an emulator that broke does. */
  breakRedraw(count = 1): void {
    this.breaking = count;
  }

  /** From now on, each write waits for release(). */
  hold(): void {
    this.held = [];
  }

  /** Takes every held write in, in order, and stops holding. */
  release(): void {
    const held = this.held ?? [];
    this.held = null;
    for (const take of held) {
      take();
    }
  }

  /** The redraw of a model fed `fed`. */
  static redrawOf(fed: readonly string[]): string {
    return `<redraw:${fed.join('')}>`;
  }
}

/** Makes fake screen models, keeping each. */
export class FakeScreenMaker implements ScreenModelMaker {
  readonly made: FakeScreenModel[] = [];

  make(size: PtySize): FakeScreenModel {
    const screen = new FakeScreenModel(size);
    this.made.push(screen);
    return screen;
  }

  /** The model made last; throws when none was. */
  last(): FakeScreenModel {
    const screen = this.made.at(-1);
    if (screen === undefined) {
      throw new Error('no screen model was made');
    }
    return screen;
  }
}
