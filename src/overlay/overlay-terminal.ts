// The overlay itself (docs/design/overlay.md, T6118): the person's terminal as the pass-through sees it, with one key
// taken out. Every byte the AI CLI draws feeds a screen model; the key draws the task view over the screen, and Esc or
// the key again draws the screen back from the model. While the view shows, what the AI CLI draws goes only to the
// model and what the person types goes nowhere but to the version band's two keys, so neither lands under or into the
// view.
import { errorMessage } from '../core/guards.ts';
import type { ShellEnd } from '../core/shell-end.ts';
import { drawBox } from './box.ts';
import { KeyScanner, type OverlayKey } from './key-scanner.ts';
import { passThrough, type HostTerminal, type PassThroughRun } from './pass-through.ts';
import type { PtySize, PtyStarter } from './pty.ts';
import type { ScreenModel, ScreenModelMaker } from './screen.ts';
import type { TaskViewSection } from './task-view.ts';
import { UpdateBand, type OverlayUpdates } from './update-band.ts';
import { typedText } from './win32-input.ts';

const ESC = '\u001b';

/** What the view shows under its title; a notice says why it shows less than it should, say an unreadable register. */
export interface OverlayContent {
  readonly sections: readonly TaskViewSection[];
  readonly notice?: string;
}

/**
 * Reads what the view shows each time it opens; it never throws, a failed read answering a notice instead. The title
 * is known before any read, so the view draws at once however long its read takes.
 */
export interface OverlayView {
  readonly title: string;
  read(): Promise<OverlayContent>;
}

/** What the view shows from the key until its read answers. */
export const READING: OverlayContent = { sections: [], notice: 'reading the tasks…' };

export interface OverlayOptions {
  readonly key: OverlayKey;
  readonly view: OverlayView;
  readonly screens: ScreenModelMaker;
  /** Where the version band's notices come from; no band without it. */
  readonly updates?: OverlayUpdates;
}

/** The person's terminal with the overlay over it: it passes everything through but the overlay key. */
export class OverlayTerminal implements HostTerminal {
  private readonly terminal: HostTerminal;
  private readonly options: OverlayOptions;
  private readonly screen: ScreenModel;
  private readonly scanner: KeyScanner;
  private readonly band: UpdateBand | undefined;
  /** The model's writes, chained so each lands in order; the overlay waits on it before drawing over or back. */
  private fed: Promise<void> = Promise.resolve();
  private shown = false;
  private disposed = false;
  /** Counts each open and close, so a slow open finds out a close came after it and draws nothing. */
  private turn = 0;
  private content: OverlayContent = READING;

  constructor(terminal: HostTerminal, options: OverlayOptions) {
    this.terminal = terminal;
    this.options = options;
    this.screen = options.screens.make(terminal.size());
    this.scanner = new KeyScanner(options.key);
    this.band = options.updates === undefined ? undefined : new UpdateBand(options.updates, () => this.bandChanged());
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
        this.guard(this.turn, this.drawOver(this.turn));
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
    // Every piece goes through the scanner, the ones typed while the view shows too, so it knows where each escape
    // sequence, reply and paste ends.
    const parts = this.scanner.scan(data);
    const pressed = parts.some((part) => part.kind === 'key');
    if (this.shown) {
      // Read as typed, so Esc and the band's keys count on Windows too, where they come as win32-input-mode events.
      const typed = typedText(data);
      if (pressed || typed === ESC) {
        this.guard(this.turn, this.close());
        return;
      }
      this.band?.press(typed);
      return;
    }
    for (const part of parts) {
      if (part.kind === 'key') {
        this.open();
        return;
      }
      listener(part.text);
    }
  }

  private open(): void {
    this.shown = true;
    this.turn += 1;
    const turn = this.turn;
    this.content = READING;
    this.guard(turn, this.load(turn));
  }

  /**
   * Draws the view at once, then reads what it shows and draws it again. The AI CLI's output is held off the screen from
   * the key on, so a view drawn only after a slow read would leave a frozen screen with no sign of the key (T7425). The
   * version band is read on its own, so a slow check never holds the tasks back.
   */
  private async load(turn: number): Promise<void> {
    await this.drawOver(turn);
    if (turn !== this.turn) {
      return;
    }
    this.guard(turn, this.refreshBand());
    const content = await this.options.view.read();
    if (turn !== this.turn) {
      return;
    }
    this.content = content;
    await this.drawOver(turn);
  }

  /** Reads the version band again and, when its line changed, draws the view that shows by then. */
  private async refreshBand(): Promise<void> {
    const before = this.band?.line();
    await this.band?.refresh();
    if (this.band?.line() !== before) {
      this.bandChanged();
    }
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
    if (turn !== this.turn || !this.shown || this.disposed) {
      return;
    }
    this.paint(this.content);
  }

  /** Draws the model's screen with `content` over it. */
  private paint(content: OverlayContent): void {
    const footer = `Esc or ${this.options.key.name} closes`;
    const band = this.band?.line();
    const { title } = this.options.view;
    const box = band === undefined ? { title, ...content, footer } : { title, ...content, band, footer };
    this.terminal.write(this.screen.redraw() + drawBox(box, this.terminal.size()));
  }

  /**
   * Runs `work` of `turn` so its failure never leaves as an unhandled rejection: nothing of `teamrig run` catches
   * one, so it would end the run and the AI CLI in its pty with it (T6810). A failure is told in the view instead.
   */
  private guard(turn: number, work: Promise<void>): void {
    work.catch((error: unknown) => this.failed(turn, error));
  }

  /**
   * The view of `turn` failed to read or draw: while it still shows, it shows why instead; when even that cannot be
   * drawn, the view closes, so what the person types reaches the AI CLI again. A failure after a close or a newer open
   * draws nothing over what shows now.
   */
  private async failed(turn: number, error: unknown): Promise<void> {
    await this.settled();
    if (turn !== this.turn || !this.shown || this.disposed) {
      return;
    }
    this.content = { sections: [], notice: `the task view failed: ${errorMessage(error)}` };
    try {
      this.paint(this.content);
    } catch {
      this.shown = false;
      try {
        this.terminal.write(this.screen.redraw());
      } catch {
        // The screen cannot be drawn back either; the AI CLI's next output draws over the view.
      }
    }
  }

  /** The band changed after an Update or Dismiss: drawn again while the view shows, kept for the next open otherwise. */
  private bandChanged(): void {
    if (this.shown && !this.disposed) {
      this.guard(this.turn, this.drawOver(this.turn));
    }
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
