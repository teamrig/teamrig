import type { ShellEnd } from '../core/shell-end.ts';
import type { AskAnswer, DrivenSession, DriverDelivery, DriverEvent, DriverStart, DriverWiring, HostDriver } from '../ports/host/driver.ts';

const DELIVERED: DriverDelivery = { kind: 'delivered' };

/** A driven session held in memory: a spec says what its host tells, and reads what the core sent it. */
export class FakeDrivenSession implements DrivenSession {
  readonly start: DriverStart;
  /** The text of each turn sent, those the host refused too. */
  readonly sent: string[] = [];
  readonly answers: { readonly id: string; readonly answer: AskAnswer }[] = [];
  interrupts = 0;
  /** What becomes of each send from now on. */
  delivery: DriverDelivery = DELIVERED;
  private readonly wiring: DriverWiring;
  private isOver = false;

  constructor(start: DriverStart, wiring: DriverWiring) {
    this.start = start;
    this.wiring = wiring;
  }

  tell(event: DriverEvent): void {
    this.wiring.tell(event);
  }

  /** The running turn answers `text` and ends. */
  completes(text: string): void {
    this.tell({ kind: 'answer', text });
    this.tell({ kind: 'turn-end', result: 'completed', usage: undefined });
  }

  /** The program ends; told once. */
  dies(end: ShellEnd = { kind: 'exited', code: 3 }): void {
    if (!this.isOver) {
      this.isOver = true;
      this.tell({ kind: 'ended', end });
    }
  }

  async send(text: string): Promise<DriverDelivery> {
    this.sent.push(text);
    return this.delivery;
  }

  async interrupt(): Promise<DriverDelivery> {
    this.interrupts += 1;
    return DELIVERED;
  }

  async answer(id: string, answer: AskAnswer): Promise<DriverDelivery> {
    this.answers.push({ id, answer });
    return DELIVERED;
  }

  async stop(): Promise<void> {
    this.dies({ kind: 'exited', code: 0 });
  }
}

/** A `HostDriver` held in memory: it starts no program, and keeps each session it started. */
export class FakeHostDriver implements HostDriver {
  readonly sessions: FakeDrivenSession[] = [];
  /** Why each start fails from now on; undefined lets it start. */
  refusal: string | undefined;

  async start(start: DriverStart, wiring: DriverWiring): Promise<DrivenSession> {
    if (this.refusal !== undefined) {
      throw new Error(this.refusal);
    }
    const session = new FakeDrivenSession(start, wiring);
    this.sessions.push(session);
    return session;
  }

  /** The session started last. */
  get latest(): FakeDrivenSession {
    const session = this.sessions.at(-1);
    if (session === undefined) {
      throw new Error('the fake driver started no session');
    }
    return session;
  }
}
