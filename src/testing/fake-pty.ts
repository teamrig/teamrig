import type { ShellEnd } from '../core/shell-end.ts';
import type { HostTerminal } from '../overlay/pass-through.ts';
import type { PtyChild, PtySize, PtyStart, PtyStarter } from '../overlay/pty.ts';

/** A program in a fake pseudo-terminal: a spec draws for it, ends it, and reads what it was sent. */
export class FakePtyChild implements PtyChild {
  /** What was written to it, in order. */
  readonly written: string[] = [];
  /** Each size it was given after its start, in order. */
  readonly resized: PtySize[] = [];
  isKilled = false;
  readonly ended: Promise<ShellEnd>;
  private readonly listeners: ((data: string) => void)[] = [];
  private finish: (end: ShellEnd) => void = () => undefined;

  readonly request: PtyStart;

  constructor(request: PtyStart) {
    this.request = request;
    this.ended = new Promise((resolve) => {
      this.finish = resolve;
    });
  }

  write(data: string): void {
    this.written.push(data);
  }

  resize(size: PtySize): void {
    this.resized.push(size);
  }

  kill(): void {
    this.isKilled = true;
    this.finish({ kind: 'signal', signal: 'SIGHUP' });
  }

  onData(listener: (data: string) => void): void {
    this.listeners.push(listener);
  }

  /** The program draws `data`. */
  draw(data: string): void {
    for (const listener of this.listeners) {
      listener(data);
    }
  }

  /** The program ends as `end` says. */
  end(end: ShellEnd): void {
    this.finish(end);
  }
}

/** Starts fake programs, keeping each; with `failure` set, every start throws it, as a program that is not there. */
export class FakePtyStarter implements PtyStarter {
  readonly children: FakePtyChild[] = [];
  failure: Error | null = null;

  start(request: PtyStart): FakePtyChild {
    if (this.failure !== null) {
      throw this.failure;
    }
    const child = new FakePtyChild(request);
    this.children.push(child);
    return child;
  }

  /** The child started last; throws when none was. */
  last(): FakePtyChild {
    const child = this.children.at(-1);
    if (child === undefined) {
      throw new Error('no program was started');
    }
    return child;
  }
}

/** A person's terminal a spec types into and resizes, keeping what was drawn and each raw mode it was put in. */
export class FakeHostTerminal implements HostTerminal {
  /** What was drawn on it, in order. */
  readonly drawn: string[] = [];
  /** Each raw mode it was put in, in order. */
  readonly rawModes: boolean[] = [];
  private current: PtySize;
  private readonly inputs = new Set<(data: string) => void>();
  private readonly resizes = new Set<() => void>();

  constructor(size: PtySize = { cols: 80, rows: 24 }) {
    this.current = size;
  }

  /** How many listeners still follow its input and its size. */
  get listening(): number {
    return this.inputs.size + this.resizes.size;
  }

  size(): PtySize {
    return this.current;
  }

  onInput(listener: (data: string) => void): () => void {
    this.inputs.add(listener);
    return () => this.inputs.delete(listener);
  }

  onResize(listener: () => void): () => void {
    this.resizes.add(listener);
    return () => this.resizes.delete(listener);
  }

  write(data: string): void {
    this.drawn.push(data);
  }

  setRaw(isRaw: boolean): void {
    this.rawModes.push(isRaw);
  }

  /** The person types `data`. */
  type(data: string): void {
    for (const listener of this.inputs) {
      listener(data);
    }
  }

  /** The person resizes the terminal to `size`. */
  resizeTo(size: PtySize): void {
    this.current = size;
    for (const listener of this.resizes) {
      listener();
    }
  }
}
