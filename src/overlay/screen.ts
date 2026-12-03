// The overlay's screen model (docs/design/overlay.md, T6118): a terminal emulator with no screen of its own, fed every
// byte the AI CLI draws, so teamrig knows what the person's screen shows and can draw it again once the overlay closes.
// It may hold anything the AI CLI printed, secrets included: nothing behind this port writes it to disk, a log or an
// error message.
import type { PtySize } from './pty.ts';

/** What the AI CLI drew, as a headless terminal holds it. */
export interface ScreenModel {
  /** Feeds what the AI CLI drew; resolves once the model holds it. */
  write(data: string): Promise<void>;
  resize(size: PtySize): void;
  /** The bytes that draw the screen the model holds over whatever the terminal shows, the cursor left where it was. */
  redraw(): string;
  /** Lets the emulator go; the model takes no write after it. */
  dispose(): void;
}

/** Makes a screen model of one size. */
export interface ScreenModelMaker {
  make(size: PtySize): ScreenModel;
}
