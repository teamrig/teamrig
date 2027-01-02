import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FakeHostTerminal, FakePtyStarter } from '../testing/fake-pty.ts';
import { FakeOverlayUpdates } from '../testing/fake-overlay-updates.ts';
import { FakeScreenMaker, FakeScreenModel } from '../testing/fake-screen.ts';
import { drawBox } from './box.ts';
import { DEFAULT_OVERLAY_KEY } from './key-scanner.ts';
import {
  OverlayTerminal,
  READING,
  runWithOverlay,
  type OverlayContent,
  type OverlayOptions,
  type OverlayView,
} from './overlay-terminal.ts';
import type { PassThroughRun } from './pass-through.ts';
import { noticeLine, resultLine, type VersionNotice } from './update-band.ts';

const KEY = DEFAULT_OVERLAY_KEY.bytes;
const ESC = '\u001b';
const TITLE = 'teamrig · s1';
const CONTENT: OverlayContent = { sections: [{ heading: 'Working on', rows: ['T1 a task'] }] };
const FOOTER = 'Esc or Ctrl+] closes';
const RUN: PassThroughRun = { program: 'ai-cli', args: [], cwd: 'work', env: {} };

/** Lets every pending promise run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A view that answers `content` as it is at the read, counting its reads; held, each read waits for its release. */
class FakeView implements OverlayView {
  readonly title = TITLE;
  reads = 0;
  private waiting: ((error?: Error) => void)[] = [];
  private isHeld = false;
  /** Set, each read fails with it. */
  failure: Error | null = null;
  content: OverlayContent;

  constructor(content: OverlayContent = CONTENT) {
    this.content = content;
  }

  hold(): void {
    this.isHeld = true;
  }

  release(): void {
    this.isHeld = false;
    this.answerHeld();
  }

  /** Answers only the read held first. */
  releaseFirst(): void {
    this.waiting.shift()?.();
  }

  /** Fails the held read with `error`. */
  fail(error: Error): void {
    this.isHeld = false;
    this.answerHeld(error);
  }

  read(): Promise<OverlayContent> {
    this.reads += 1;
    if (this.failure !== null) {
      return Promise.reject(this.failure);
    }
    if (!this.isHeld) {
      return Promise.resolve(this.content);
    }
    const { content } = this;
    return new Promise((resolve, reject) => {
      this.waiting.push((error) => (error === undefined ? resolve(content) : reject(error)));
    });
  }

  private answerHeld(error?: Error): void {
    const waiting = this.waiting;
    this.waiting = [];
    for (const answer of waiting) {
      answer(error);
    }
  }
}

interface Rig {
  readonly terminal: FakeHostTerminal;
  readonly overlay: OverlayTerminal;
  readonly screen: FakeScreenModel;
  readonly view: FakeView;
  /** What the AI CLI was sent, in order. */
  readonly typed: string[];
  /** The AI CLI draws `data`. */
  draw(data: string): void;
}

function rig(view = new FakeView(), updates?: FakeOverlayUpdates): Rig {
  const terminal = new FakeHostTerminal({ cols: 100, rows: 20 });
  const screens = new FakeScreenMaker();
  const base = { key: DEFAULT_OVERLAY_KEY, view, screens };
  const overlay = new OverlayTerminal(terminal, updates === undefined ? base : { ...base, updates });
  const typed: string[] = [];
  overlay.onInput((data) => typed.push(data));
  return { terminal, overlay, screen: screens.last(), view, typed, draw: (data) => overlay.write(data) };
}

const boxOf = (content: OverlayContent, size = { cols: 100, rows: 20 }): string =>
  drawBox({ title: TITLE, ...content, footer: FOOTER }, size);

/** The screen of a model fed `fed` with the view showing `content` over it. */
const viewOver = (fed: readonly string[], content: OverlayContent): string => FakeScreenModel.redrawOf(fed) + boxOf(content);

const NEWER: VersionNotice = { name: 'teamrig', installed: '1.2.0', newest: '1.3.0' };

/** The screen drawn from nothing with the view over it, `band` in its top line. */
const withBand = (band: string): string =>
  FakeScreenModel.redrawOf([]) + drawBox({ title: TITLE, ...CONTENT, band, footer: FOOTER }, { cols: 100, rows: 20 });

describe('OverlayTerminal', () => {
  it('passes every byte both ways while closed, the model fed all the AI CLI draws', async () => {
    const { terminal, screen, typed, draw } = rig();
    draw('ready> ');
    terminal.type('hi\r');
    await settle();
    assert.deepEqual(terminal.drawn, ['ready> ']);
    assert.deepEqual(typed, ['hi\r']);
    assert.deepEqual(screen.fed, ['ready> ']);
  });

  it('opens on the key: the screen drawn from the model, the view over it, the key never sent on', async () => {
    const { terminal, overlay, view, typed, draw } = rig();
    draw('ready> ');
    terminal.type(KEY);
    await settle();
    assert.equal(overlay.isShown, true);
    assert.equal(view.reads, 1);
    assert.deepEqual(typed, []);
    assert.deepEqual(terminal.drawn, ['ready> ', viewOver(['ready> '], READING), viewOver(['ready> '], CONTENT)]);
  });

  it('sends on what was typed before the key in the same piece, and drops what came after it', async () => {
    const { terminal, typed } = rig();
    terminal.type(`ab${KEY}cd`);
    await settle();
    assert.deepEqual(typed, ['ab']);
  });

  it('while open, keeps what the AI CLI draws off the screen and what the person types from the AI CLI', async () => {
    const { terminal, screen, typed, draw } = rig();
    terminal.type(KEY);
    await settle();
    const drawnBefore = terminal.drawn.length;
    draw('late output');
    terminal.type('x');
    terminal.type(`${ESC}[A`);
    await settle();
    assert.equal(terminal.drawn.length, drawnBefore);
    assert.deepEqual(typed, []);
    assert.deepEqual(screen.fed, ['late output']);
  });

  it('sends on a key byte that is not the person pressing it, as in a bracketed paste', async () => {
    const { terminal, overlay, typed } = rig();
    const paste = `${ESC}[200~a${KEY}b${ESC}[201~`;
    terminal.type(paste);
    await settle();
    assert.equal(overlay.isShown, false);
    assert.deepEqual(typed, [paste]);
  });

  it('opens on the key in its kitty keyboard form, and closes on it', async () => {
    const { terminal, overlay, typed } = rig();
    terminal.type(`${ESC}[93;5u`);
    await settle();
    assert.equal(overlay.isShown, true);
    terminal.type(`${ESC}[93;5u`);
    await settle();
    assert.equal(overlay.isShown, false);
    assert.deepEqual(typed, []);
  });

  it('opens on the key in its win32-input-mode form, and closes on Esc in that form', async () => {
    const { terminal, overlay, typed } = rig();
    terminal.type(`${ESC}[221;27;29;1;8;1_${ESC}[221;27;29;0;8;1_`);
    await settle();
    assert.equal(overlay.isShown, true);
    terminal.type(`${ESC}[27;1;27;1;0;1_${ESC}[27;1;27;0;0;1_`);
    await settle();
    assert.equal(overlay.isShown, false);
    assert.deepEqual(typed, []);
  });

  for (const [name, closer] of [
    ['Esc', ESC],
    ['the key again', KEY],
  ] as const) {
    it(`closes on ${name}, the screen drawn back from the model with what came while it was open`, async () => {
      const { terminal, overlay, typed, draw } = rig();
      draw('one ');
      terminal.type(KEY);
      await settle();
      draw('two');
      terminal.type(closer);
      await settle();
      assert.equal(overlay.isShown, false);
      assert.deepEqual(typed, []);
      assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf(['one ', 'two']));
      draw('three');
      assert.equal(terminal.drawn.at(-1), 'three');
    });
  }

  it('waits for the model to take every byte before drawing over the screen or back', async () => {
    const { terminal, screen, draw } = rig();
    screen.hold();
    draw('slow');
    terminal.type(KEY);
    await settle();
    assert.deepEqual(terminal.drawn, ['slow']);
    screen.release();
    await settle();
    assert.deepEqual(terminal.drawn, ['slow', viewOver(['slow'], READING), viewOver(['slow'], CONTENT)]);
    screen.hold();
    draw('more');
    terminal.type(ESC);
    await settle();
    assert.equal(terminal.drawn.length, 3);
    screen.release();
    await settle();
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf(['slow', 'more']));
  });

  it('draws the view at once while its read is slow, over the screen as it was at the key, then the tasks', async () => {
    const view = new FakeView();
    view.hold();
    const { terminal, draw } = rig(view);
    draw('logo');
    terminal.type(KEY);
    await settle();
    assert.deepEqual(terminal.drawn, ['logo', viewOver(['logo'], READING)]);
    view.release();
    await settle();
    assert.deepEqual(terminal.drawn.slice(2), [viewOver(['logo'], CONTENT)]);
  });

  it('draws the view before its read starts, so a read that holds the process cannot hide it', async () => {
    const terminal = new FakeHostTerminal({ cols: 100, rows: 20 });
    let drawnAtRead: readonly string[] = [];
    const view: OverlayView = {
      title: TITLE,
      read: async () => {
        drawnAtRead = [...terminal.drawn];
        return CONTENT;
      },
    };
    new OverlayTerminal(terminal, { key: DEFAULT_OVERLAY_KEY, view, screens: new FakeScreenMaker() }).onInput(() => undefined);
    terminal.type(KEY);
    await settle();
    assert.deepEqual(drawnAtRead, [viewOver([], READING)]);
  });

  it('reads nothing when it was closed before its first draw', async () => {
    const { terminal, screen, view, draw } = rig();
    screen.hold();
    draw('slow');
    terminal.type(KEY);
    terminal.type(ESC);
    screen.release();
    await settle();
    assert.equal(view.reads, 0);
    assert.deepEqual(terminal.drawn, ['slow', FakeScreenModel.redrawOf(['slow'])]);
  });

  it('never shows the answer of an earlier open in a later one', async () => {
    const view = new FakeView({ sections: [], notice: 'old' });
    view.hold();
    const { terminal } = rig(view);
    terminal.type(KEY);
    await settle();
    terminal.type(ESC);
    await settle();
    view.content = CONTENT;
    terminal.type(KEY);
    await settle();
    view.releaseFirst();
    await settle();
    // A resize draws what the view holds by now.
    terminal.resizeTo({ cols: 100, rows: 20 });
    await settle();
    assert.equal(terminal.drawn.at(-1), viewOver([], READING));
    view.release();
    await settle();
    assert.equal(terminal.drawn.at(-1), viewOver([], CONTENT));
  });

  it('draws nothing when it was closed before its read answered', async () => {
    const view = new FakeView();
    view.hold();
    const { terminal, overlay } = rig(view);
    terminal.type(KEY);
    await settle();
    terminal.type(ESC);
    await settle();
    view.release();
    await settle();
    assert.equal(overlay.isShown, false);
    assert.deepEqual(terminal.drawn, [viewOver([], READING), FakeScreenModel.redrawOf([])]);
  });

  it('shows the notice of a view that could not read the register', async () => {
    const failed: OverlayContent = { sections: [], notice: 'cannot read the register' };
    const { terminal } = rig(new FakeView(failed));
    terminal.type(KEY);
    await settle();
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf([]) + boxOf(failed));
  });

  it('shows why when its read failed, instead of ending the run, and closes on Esc', async () => {
    const view = new FakeView();
    view.failure = new Error('register gone');
    const { terminal, overlay, typed } = rig(view);
    terminal.type(KEY);
    await settle();
    const failed: OverlayContent = { sections: [], notice: 'the task view failed: register gone' };
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf([]) + boxOf(failed));
    terminal.type(ESC);
    await settle();
    assert.equal(overlay.isShown, false);
    terminal.type('hi');
    assert.deepEqual(typed, ['hi']);
  });

  it('shows why when drawing the view failed, keeping its title', async () => {
    const { terminal, overlay, screen } = rig();
    screen.breakRedraw();
    terminal.type(KEY);
    await settle();
    assert.equal(overlay.isShown, true);
    const failed: OverlayContent = {
      sections: [],
      notice: 'the task view failed: the emulator could not draw the screen',
    };
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf([]) + boxOf(failed));
  });

  it('closes when not even the failure can be drawn, so typing reaches the AI CLI again', async () => {
    const { terminal, overlay, screen, typed } = rig();
    screen.breakRedraw(2);
    terminal.type(KEY);
    await settle();
    assert.equal(overlay.isShown, false);
    assert.deepEqual(terminal.drawn, [FakeScreenModel.redrawOf([])]);
    terminal.type('hi');
    assert.deepEqual(typed, ['hi']);
  });

  it('draws nothing when its read fails after it was closed', async () => {
    const view = new FakeView();
    view.hold();
    const { terminal, overlay } = rig(view);
    terminal.type(KEY);
    await settle();
    terminal.type(ESC);
    await settle();
    view.fail(new Error('late'));
    await settle();
    assert.equal(overlay.isShown, false);
    assert.deepEqual(terminal.drawn, [viewOver([], READING), FakeScreenModel.redrawOf([])]);
  });

  it('closes even when the screen cannot be drawn back, and keeps passing keys on', async () => {
    const { terminal, overlay, screen, typed } = rig();
    terminal.type(KEY);
    await settle();
    screen.breakRedraw();
    terminal.type(ESC);
    await settle();
    assert.equal(overlay.isShown, false);
    terminal.type('hi');
    assert.deepEqual(typed, ['hi']);
  });

  it('keeps feeding the model after a write it refused', async () => {
    const { terminal, screen, draw } = rig();
    screen.refuse();
    draw('lost');
    draw('kept');
    await settle();
    assert.deepEqual(terminal.drawn, ['lost', 'kept']);
    assert.deepEqual(screen.fed, ['kept']);
  });

  it('resizes the model and passes the resize on; while open, draws screen and view again at the new size', async () => {
    const { terminal, overlay, screen } = rig();
    const sizes: number[] = [];
    overlay.onResize(() => sizes.push(overlay.size().cols));
    terminal.resizeTo({ cols: 90, rows: 20 });
    assert.deepEqual(screen.resized, [{ cols: 90, rows: 20 }]);
    assert.deepEqual(sizes, [90]);
    terminal.type(KEY);
    await settle();
    terminal.resizeTo({ cols: 70, rows: 15 });
    await settle();
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf([]) + boxOf(CONTENT, { cols: 70, rows: 15 }));
  });

  it('on dispose, draws the screen back if the view shows, lets the model go and takes nothing after', async () => {
    const { terminal, overlay, screen, draw } = rig();
    draw('a');
    terminal.type(KEY);
    await settle();
    overlay.dispose();
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf(['a']));
    assert.equal(screen.isDisposed, true);
    const drawn = terminal.drawn.length;
    draw('after');
    await settle();
    assert.equal(terminal.drawn.length, drawn);
  });
});

describe('OverlayTerminal version band', () => {
  it('draws the band at the top of the view when a newer version is out, and none when there is not', async () => {
    const updates = new FakeOverlayUpdates([NEWER]);
    const { terminal } = rig(new FakeView(), updates);
    terminal.type(KEY);
    await settle();
    assert.equal(terminal.drawn.at(-1), withBand(noticeLine(NEWER, 0)));
    terminal.type(ESC);
    await settle();
    updates.listed = [];
    terminal.type(KEY);
    await settle();
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf([]) + boxOf(CONTENT));
    assert.equal(updates.reads, 2, 'the notices are read again at each open');
  });
  it('never holds the tasks back for a slow check, and draws the band once it answers', async () => {
    const updates = new FakeOverlayUpdates([NEWER]);
    updates.holdNotices();
    const { terminal } = rig(new FakeView(), updates);
    terminal.type(KEY);
    await settle();
    assert.equal(terminal.drawn.at(-1), viewOver([], CONTENT));
    const drawn = terminal.drawn.length;
    updates.releaseNotices();
    await settle();
    assert.equal(terminal.drawn.at(-1), withBand(noticeLine(NEWER, 0)));
    assert.equal(terminal.drawn.length, drawn + 1);
  });


  it('on U, runs the update and draws the band again while it runs and once it ended, the key never sent on', async () => {
    const updates = new FakeOverlayUpdates([NEWER]);
    updates.hold();
    const { terminal, typed } = rig(new FakeView(), updates);
    terminal.type(KEY);
    await settle();
    terminal.type('u');
    await settle();
    assert.equal(terminal.drawn.at(-1), withBand('installing teamrig 1.3.0…'));
    updates.release();
    await settle();
    assert.deepEqual(updates.updated, [NEWER]);
    assert.equal(terminal.drawn.at(-1), withBand(resultLine(NEWER, { ok: true })));
    assert.deepEqual(typed, []);
  });

  it('on D, dismisses the notice and draws the view again without it', async () => {
    const updates = new FakeOverlayUpdates([NEWER]);
    const { terminal } = rig(new FakeView(), updates);
    terminal.type(KEY);
    await settle();
    terminal.type('d');
    await settle();
    assert.deepEqual(updates.dismissed, [NEWER]);
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf([]) + boxOf(CONTENT));
  });

  it('on D in its win32-input-mode form, dismisses the notice', async () => {
    const updates = new FakeOverlayUpdates([NEWER]);
    const { terminal } = rig(new FakeView(), updates);
    terminal.type(KEY);
    await settle();
    terminal.type(`${ESC}[68;32;100;1;0;1_${ESC}[68;32;100;0;0;1_`);
    await settle();
    assert.deepEqual(updates.dismissed, [NEWER]);
  });

  it('draws nothing over the screen when an update ends after the view closed, and tells of it at the next open', async () => {
    const updates = new FakeOverlayUpdates([NEWER]);
    updates.hold();
    const { terminal } = rig(new FakeView(), updates);
    terminal.type(KEY);
    await settle();
    terminal.type('u');
    terminal.type(ESC);
    await settle();
    updates.release();
    await settle();
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf([]));
    updates.listed = [];
    terminal.type(KEY);
    await settle();
    assert.equal(terminal.drawn.at(-1), withBand(resultLine(NEWER, { ok: true })));
  });

  it('takes the band keys as nothing without a notice source', async () => {
    const { terminal, typed } = rig();
    terminal.type(KEY);
    await settle();
    const drawn = terminal.drawn.length;
    terminal.type('u');
    terminal.type('d');
    await settle();
    assert.equal(terminal.drawn.length, drawn);
    assert.deepEqual(typed, []);
  });
});

describe('runWithOverlay', () => {
  const options = (screens: FakeScreenMaker): OverlayOptions => ({
    key: DEFAULT_OVERLAY_KEY,
    view: new FakeView(),
    screens,
  });

  it('runs the program through the overlay, and on its end draws the screen back and lets the model go', async () => {
    const starter = new FakePtyStarter();
    const terminal = new FakeHostTerminal({ cols: 100, rows: 20 });
    const screens = new FakeScreenMaker();
    const running = runWithOverlay(starter, terminal, RUN, options(screens));
    await settle();
    const child = starter.last();
    child.draw('hello');
    terminal.type(`hi${KEY}`);
    await settle();
    assert.deepEqual(child.written, ['hi']);
    child.end({ kind: 'exited', code: 2 });
    assert.deepEqual(await running, { kind: 'exited', code: 2 });
    assert.equal(terminal.drawn.at(-1), FakeScreenModel.redrawOf(['hello']));
    assert.equal(screens.last().isDisposed, true);
    assert.deepEqual(terminal.rawModes, [true, false]);
  });

  it('lets the model go when the program cannot start', async () => {
    const starter = new FakePtyStarter();
    starter.failure = new Error('not there');
    const screens = new FakeScreenMaker();
    await assert.rejects(runWithOverlay(starter, new FakeHostTerminal(), RUN, options(screens)), /not there/);
    assert.equal(screens.last().isDisposed, true);
  });
});
