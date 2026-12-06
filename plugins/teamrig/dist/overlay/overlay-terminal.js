import { drawBox } from "./box.js";
import { KeyScanner } from "./key-scanner.js";
import { passThrough } from "./pass-through.js";
import { UpdateBand } from "./update-band.js";
import { typedText } from "./win32-input.js";
const ESC = '\u001b';
/** The person's terminal with the overlay over it: it passes everything through but the overlay key. */
export class OverlayTerminal {
    terminal;
    options;
    screen;
    scanner;
    band;
    /** The model's writes, chained so each lands in order; the overlay waits on it before drawing over or back. */
    fed = Promise.resolve();
    shown = false;
    disposed = false;
    /** Counts each open and close, so a slow open finds out a close came after it and draws nothing. */
    turn = 0;
    content = null;
    constructor(terminal, options) {
        this.terminal = terminal;
        this.options = options;
        this.screen = options.screens.make(terminal.size());
        this.scanner = new KeyScanner(options.key);
        this.band = options.updates === undefined ? undefined : new UpdateBand(options.updates, () => this.bandChanged());
    }
    /** Whether the view shows now. */
    get isShown() {
        return this.shown;
    }
    size() {
        return this.terminal.size();
    }
    onInput(listener) {
        return this.terminal.onInput((data) => this.input(data, listener));
    }
    onResize(listener) {
        return this.terminal.onResize(() => {
            this.screen.resize(this.terminal.size());
            listener();
            if (this.shown) {
                void this.drawOver(this.turn);
            }
        });
    }
    write(data) {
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
    setRaw(isRaw) {
        this.terminal.setRaw(isRaw);
    }
    /** Draws the screen back if the view still shows and lets the model go; the overlay takes nothing after it. */
    dispose() {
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
    input(data, listener) {
        // Every piece goes through the scanner, the ones typed while the view shows too, so it knows where each escape
        // sequence, reply and paste ends.
        const parts = this.scanner.scan(data);
        const pressed = parts.some((part) => part.kind === 'key');
        if (this.shown) {
            // Read as typed, so Esc and the band's keys count on Windows too, where they come as win32-input-mode events.
            const typed = typedText(data);
            if (pressed || typed === ESC) {
                void this.close();
                return;
            }
            this.band?.press(typed);
            return;
        }
        for (const part of parts) {
            if (part.kind === 'key') {
                void this.open();
                return;
            }
            listener(part.text);
        }
    }
    async open() {
        this.shown = true;
        this.turn += 1;
        const turn = this.turn;
        this.content = null;
        const [content] = await Promise.all([this.options.view.read(), this.band?.refresh()]);
        this.content = content;
        await this.drawOver(turn);
    }
    async close() {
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
    async drawOver(turn) {
        await this.settled();
        const content = this.content;
        if (turn !== this.turn || !this.shown || this.disposed || content === null) {
            return;
        }
        const footer = `Esc or ${this.options.key.name} closes`;
        const band = this.band?.line();
        const box = band === undefined ? { ...content, footer } : { ...content, band, footer };
        this.terminal.write(this.screen.redraw() + drawBox(box, this.terminal.size()));
    }
    /** The band changed after an Update or Dismiss: drawn again while the view shows, kept for the next open otherwise. */
    bandChanged() {
        if (this.shown && !this.disposed) {
            void this.drawOver(this.turn);
        }
    }
    /** Waits until the model holds every byte written so far, writes that came while waiting included. */
    async settled() {
        let seen;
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
export async function runWithOverlay(starter, terminal, run, options) {
    const overlay = new OverlayTerminal(terminal, options);
    try {
        return await passThrough(starter, overlay, run);
    }
    finally {
        overlay.dispose();
    }
}
