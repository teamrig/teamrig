// The overlay itself (docs/design/overlay.md, T6118): the person's terminal as the pass-through sees it, with one key
// taken out. Every byte the AI CLI draws feeds a screen model; the key draws the task view over the screen, and Esc or
// the key again draws the screen back from the model. While the view shows, what the AI CLI draws goes only to the
// model and what the person types goes nowhere, so neither lands under or into the view.
import type { ShellEnd } from '../core/shell-end.ts';
import { drawBox } from './box.ts';
import { passThrough, type HostTerminal, type PassThroughRun } from './pass-through.ts';
import type { PtySize, PtyStarter } from './pty.ts';
import type { ScreenModel, ScreenModelMaker } from './screen.ts';
import type { TaskViewSection } from './task-view.ts';

const ESC = '\u001b';

/** The one key teamrig reads: the bytes the terminal sends for it, and its name as the footer shows it. */
export interface OverlayKey {
  readonly bytes: string;
  readonly name: string;
}

/** Ctrl+G: a bell no AI CLI binds, sent as one byte by every terminal. */
export const DEFAULT_OVERLAY_KEY: OverlayKey = { bytes: '\u0007', name: 'Ctrl+G' };

/** What the view shows; a notice says why it shows less than it should, say when the register cannot be read. */
export interface OverlayContent {
  readonly title: string;
  readonly sections: readonly TaskViewSection[];
  readonly notice?: string;
}

/** Reads what the view shows each time it opens; it never throws, a failed read answering a notice instead. */
export interface OverlayView {
  read(): Promise<OverlayContent>;
}

export interface OverlayOptions {
  readonly key: OverlayKey;
  readonly view: OverlayView;
  readonly screens: ScreenModelMaker;
}

/** The person's terminal with the overlay over it: it passes everything through but the overlay key. */
export class OverlayTerminal implements HostTerminal {
  private readonly terminal: HostTerminal;
  private readonly options: OverlayOptions;
  private readonly screen: ScreenModel;
  /** The model's writes, chained so each lands in order; the overlay waits on it before drawing over or back. */
  private fed: Promise<void> = Promise.resolve();
  private shown = false;
  private disposed = false;
  /** Counts each open and close, so a slow open finds out a close came after it and draws nothing. */
  private turn = 0;
  private content: OverlayContent | null = null;

  constructor(terminal: HostTerminal, options: OverlayOptions) {
    this.terminal = terminal;
    this.options = options;
    this.screen = options.screens.make(terminal.size());
  }

  /** Whether the view shows now. */
  get isShown(): boolean {
    return this.shown;
  }

  size(): PtySize {
    return this.terminal.size();
  }

  onInput(listener: (data: string) => void): () => void {
    return this.terminal.onInput((data) => this.input(data, listener));
  }

  onResize(listener: () => void): () => void {
    return this.terminal.onResize(() => {
      this.screen.resize(this.terminal.size());
      listener();
      if (this.shown) {
        void this.drawOver(this.turn);
      }
    });
  }

  write(data: string): void {
    if (this.disposed) {
      return;
    }
    // A write the model refuses must not stop the ones after it: the person's screen still gets every byte, and the
    // next redraw shows what the model kept.
    this.fed = this.fed.then(() => this.screen.write(data)).catch(() => undefined);
    if (!this.shown) {
      this.terminal.write(data);
    }
  }

  setRaw(isRaw: boolean): void {
    this.terminal.setRaw(isRaw);
  }

  /** Draws the screen back if the view still shows and lets the model go; the overlay takes nothing after it. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.turn += 1;
    if (this.shown) {
      this.shown = false;
      this.terminal.write(this.screen.redraw());
    }
    this.screen.dispose();
  }

  private input(data: string, listener: (data: string) => void): void {
    const { bytes } = this.options.key;
    if (this.shown) {
      if (data.includes(bytes) || data === ESC) {
        void this.close();
      }
      return;
    }
    const at = data.indexOf(bytes);
    if (at === -1) {
      listener(data);
      return;
    }
    if (at > 0) {
      listener(data.slice(0, at));
    }
    void this.open();
  }

  private async open(): Promise<void> {
    this.shown = true;
    this.turn += 1;
    const turn = this.turn;
    this.content = await this.options.view.read();
    await this.drawOver(turn);
  }

  private async close(): Promise<void> {
    this.turn += 1;
    const turn = this.turn;
    await this.settled();
    if (turn !== this.turn || this.disposed) {
      return;
    }
    this.shown = false;
    this.terminal.write(this.screen.redraw());
  }

  /** Draws the model's screen, then the view over it, unless the overlay moved on from `turn` meanwhile. */
  private async drawOver(turn: number): Promise<void> {
    await this.settled();
    const content = this.content;
    if (turn !== this.turn || !this.shown || this.disposed || content === null) {
      return;
    }
    const footer = `Esc or ${this.options.key.name} closes`;
    this.terminal.write(this.screen.redraw() + drawBox({ ...content, footer }, this.terminal.size()));
  }

  /** Waits until the model holds every byte written so far, writes that came while waiting included. */
  private async settled(): Promise<void> {
    let seen: Promise<void>;
    do {
      seen = this.fed;
      await seen;
    } while (seen !== this.fed);
  }
}

/**
 * Runs `run` as passThrough does, with the overlay over `terminal`; however the run ends, the screen is drawn back if
 * the view still shows and the model is let go.
 */
export async function runWithOverlay(
  starter: PtyStarter,
  terminal: HostTerminal,
  run: PassThroughRun,
  options: OverlayOptions,
): Promise<ShellEnd> {
  const overlay = new OverlayTerminal(terminal, options);
  try {
    return await passThrough(starter, overlay, run);
  } finally {
    overlay.dispose();
  }
}
