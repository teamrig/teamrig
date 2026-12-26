import { errorMessage } from '../core/guards.ts';
import { InOrder } from '../core/in-order.ts';
import { endText, type ShellEnd } from '../core/shell-end.ts';
import { askTakes, type AskAnswer, type DrivenProgramStarter, type DrivenSession, type DriverDelivery, type DriverEvent, type HostAsk, type HostDriver } from '../ports/host/driver.ts';
import type { AskLog, OpenAsk } from './ask-log.ts';
import type { EventLog } from './event-log.ts';
import type { AskClosing, HeadlessState, MessageEvent, MessageFact, TurnResult } from './records.ts';
import type { OwnedSession, SessionList } from './session-list.ts';

/** How many turns may wait for the running one to end; past that a sender is refused and told. */
export const MAX_WAITING_TURNS = 100;

export interface HeldSessionDeps {
  readonly events: EventLog;
  readonly asks: AskLog;
  readonly list: SessionList;
  /** The driver of the session's AI CLI; undefined when that one has none. */
  readonly driver: HostDriver | undefined;
  readonly program: DrivenProgramStarter;
  /** Told of a failure no caller waits for. It never throws. */
  readonly report: (problem: string) => void;
}

/** Whether a message is on record, to be sent once and in its turn. */
export type MessageOutcome = { readonly kind: 'taken'; readonly seq: number } | { readonly kind: 'refused'; readonly reason: string };

/** A person's or a session's answer to one open ask, and where it was given. */
export interface AskReply {
  readonly ask: string;
  readonly answer: AskAnswer;
  readonly by: string;
  readonly where: string;
}

/** The messages one turn takes, and the one whose text it starts on. */
interface Turn {
  readonly took: readonly MessageEvent[];
  readonly prompt: MessageEvent;
}

/** How a turn ended that its host did not end. */
interface TurnCut {
  readonly result: TurnResult;
  readonly error: string | undefined;
}

const RUNNER_ENDED: TurnCut = { result: 'failed', error: 'the runner ended while this turn ran' };
const CLOSED: TurnCut = { result: 'interrupted', error: undefined };

/** The next turn: the oldest message alone, or, when that is a wake, every waiting wake on the newest one's text. */
function nextTurn(waiting: readonly MessageEvent[]): Turn | undefined {
  const oldest = waiting[0];
  if (oldest === undefined) {
    return undefined;
  }
  const took = oldest.wake ? waiting.filter(({ wake }) => wake) : [oldest];
  return { took, prompt: took.at(-1) ?? oldest };
}

/** How many turns `waiting` becomes: one for each message, and one for all its wakes. */
function turnsIn(waiting: readonly MessageEvent[]): number {
  const messages = waiting.filter(({ wake }) => !wake).length;
  return messages < waiting.length ? messages + 1 : messages;
}

/**
 * One session that runs with no tab, as the runner holds it (T7985): it sends one message a turn, in order, and
 * records what the host's driver tells. All its work runs one piece at a time, and where it stands is read from its
 * records, so a restarted runner goes on where this one stopped.
 *
 * A turn is on record before it is sent and its messages are given back only when the host surely got none of them, so
 * no message is sent twice. A program that ends in mid-turn is started again for the messages that wait; one that ends
 * idle, cannot start or refuses a turn is tried again at the next message, so a broken AI CLI is never started in a loop.
 */
export class HeldSession {
  private readonly deps: HeldSessionDeps;
  private readonly order = new InOrder();
  private owned: OwnedSession;
  /** The host's program; undefined while none runs. */
  private driven: DrivenSession | undefined;
  private state: HeadlessState | undefined;
  /** Each waiting message as it was sent: the log keeps its text with the secrets hidden. */
  private readonly exact = new Map<number, string>();
  /** Whether the program was told to stop and has not ended yet. */
  private stopping = false;
  /** Why this session stopped the program itself. */
  private fault: string | undefined;
  /** Whether the session is being closed for good. */
  private closing = false;
  /** Set once the runner leaves the session to its successor; called when the program is gone. */
  private left: (() => void) | undefined;

  constructor(deps: HeldSessionDeps, owned: OwnedSession) {
    this.deps = deps;
    this.owned = owned;
  }

  /**
   * Starts the program, in the session's conversation when it has one, after closing what a former runner left open;
   * then the waiting messages follow. The reason when it cannot start.
   */
  open(): Promise<string | undefined> {
    return this.order
      .run(async () => {
        const reason = await this.begin();
        if (reason === undefined) {
          this.later(() => this.next());
        }
        return reason;
      })
      .catch((error: unknown) => {
        this.giveUp(error);
        return errorMessage(error);
      });
  }

  /** Records `message` and sends it once its turn comes; refused when too many wait. Rejects when it is not on record. */
  message(message: MessageFact): Promise<MessageOutcome> {
    return this.order.run(async () => {
      if (this.closing) {
        return { kind: 'refused', reason: `session ${this.owned.id} is being closed` };
      }
      const { waiting } = await this.deps.events.conversation();
      const joinsWakes = message.wake && waiting.some(({ wake }) => wake);
      if (!joinsWakes && turnsIn(waiting) >= MAX_WAITING_TURNS) {
        return { kind: 'refused', reason: `session ${this.owned.id} has ${MAX_WAITING_TURNS} messages waiting already; send this one again once some are taken` };
      }
      const { seq } = await this.deps.events.record(message);
      this.exact.set(seq, message.text);
      this.later(() => this.next());
      return { kind: 'taken', seq };
    });
  }

  /** Answers an open ask, once. The answer is on record before the host gets it, so nothing is allowed unrecorded. */
  answer({ ask, answer, by, where }: AskReply): Promise<DriverDelivery> {
    return this.order.run(async () => {
      const { driven } = this;
      const open = (await this.openAsks()).find((one) => one.ask === ask);
      if (driven === undefined || open === undefined) {
        return { kind: 'refused', reason: 'that ask is not open: it was answered, taken back, or lost with its turn' };
      }
      if (!askTakes(open.type, answer)) {
        return { kind: 'refused', reason: `an ask of the kind ${open.type} does not take the answer ${answer.kind}` };
      }
      try {
        await this.closeAsk(ask, { outcome: 'answered', answer, by, where });
      } catch (error) {
        // Half on record it can be answered no more, and its turn would wait for ever.
        this.giveUp(error);
        throw error;
      }
      this.later(() => this.goOn());
      return driven.answer(ask, answer);
    });
  }

  /** Stops the turn that runs; the session goes on with its next message. */
  interrupt(): Promise<DriverDelivery> {
    return this.order.run(async () => {
      const { running } = await this.deps.events.conversation();
      return this.driven === undefined || running === undefined ? { kind: 'refused', reason: `session ${this.owned.id} runs no turn` } : this.driven.interrupt();
    });
  }

  /** Ends the session for good, in mid-turn too; done once its last events are on record. */
  async close(): Promise<void> {
    this.closing = true;
    await this.order.run(() => this.end());
    // The program's end was told before `end` was done, so the step that records it is in line before this one.
    await this.order.run(() => Promise.resolve());
  }

  /**
   * Leaves the session to the runner's successor: the running turn ends, no other starts, then the program is stopped.
   * Messages are still taken; they wait for the successor.
   */
  leave(): Promise<void> {
    return new Promise((left) => {
      this.left = left;
      this.later(() => this.next());
    });
  }

  /** Does `work` in its turn, with nobody waiting for it. */
  private later(work: () => Promise<void>): void {
    this.order.run(work).catch((error: unknown) => {
      this.giveUp(error);
    });
  }

  /** Stops the program after a failure, mostly of a write: teamrig runs no session it cannot keep the record of. */
  private giveUp(error: unknown): void {
    this.deps.report(`session ${this.owned.id}: ${errorMessage(error)}`);
    if (this.driven === undefined) {
      this.left?.();
      return;
    }
    this.end().catch((failure: unknown) => {
      this.deps.report(`session ${this.owned.id} did not stop: ${errorMessage(failure)}`);
    });
  }

  private async end(): Promise<void> {
    if (this.driven !== undefined) {
      this.stopping = true;
      await this.driven.stop();
    }
  }

  /** Starts the program; the reason, on record too, when it cannot. */
  private async begin(): Promise<string | undefined> {
    await this.cutTurn(RUNNER_ENDED);
    const { host, start, conversation } = this.owned;
    const { driver, program } = this.deps;
    try {
      if (driver === undefined) {
        throw new Error(`teamrig cannot run ${host} with no tab`);
      }
      const tell = (event: DriverEvent): void => {
        this.later(() => this.take(event));
      };
      this.driven = await driver.start({ ...start, resume: conversation }, { program, tell });
    } catch (error) {
      const reason = errorMessage(error);
      await this.deps.events.record({ kind: 'turn-end', result: 'failed', usage: undefined, error: reason, unsent: true });
      await this.enter('ended');
      return reason;
    }
    await this.enter('started');
    return undefined;
  }

  /** Sends the next waiting turn, unless one runs or the session is on its way out. */
  private async next(): Promise<void> {
    if (this.driven === undefined && this.left !== undefined) {
      // Before the check for a close: a session closed while the runner hands over must not hold it up.
      this.left();
      return;
    }
    if (this.closing || this.stopping) {
      return;
    }
    const { waiting, running } = await this.deps.events.conversation();
    if (this.driven !== undefined && (running !== undefined || (await this.openAsks()).length > 0)) {
      return;
    }
    if (this.left !== undefined) {
      await this.end();
      return;
    }
    const turn = nextTurn(waiting);
    if (turn !== undefined) {
      await this.send(turn);
    } else if (this.driven !== undefined) {
      await this.enter('idle');
    }
  }

  private async send({ took, prompt }: Turn): Promise<void> {
    if (this.driven === undefined && (await this.begin()) !== undefined) {
      return;
    }
    const { driven } = this;
    if (driven === undefined) {
      return;
    }
    await this.enter('working', took.map(({ seq }) => seq));
    const delivery = await driven.send(this.exact.get(prompt.seq) ?? prompt.text);
    if (delivery.kind === 'refused') {
      await this.deps.events.record({ kind: 'turn-end', result: 'failed', usage: undefined, error: delivery.reason, unsent: true });
      await this.enter('idle');
      return;
    }
    for (const { seq } of took) {
      this.exact.delete(seq);
    }
    if (delivery.kind === 'unknown') {
      // The host may run the turn or not, and only a new start of its program tells where the session stands.
      this.fault = delivery.reason;
      await this.end();
    }
  }

  /** Records what the driver told. */
  private async take(event: DriverEvent): Promise<void> {
    switch (event.kind) {
      case 'started':
        return this.converse(event.conversation);
      case 'answer':
        await this.deps.events.record({ kind: 'answer', text: event.text });
        return;
      case 'ask':
        return this.askUser(event.ask);
      case 'ask-gone':
        await this.closeAsk(event.id, { outcome: 'gone' });
        return this.goOn();
      case 'turn-end':
        await this.closeAsks({ outcome: 'gone' });
        await this.deps.events.record({ kind: 'turn-end', result: event.result, usage: event.usage, error: event.result === 'failed' ? event.error : undefined, unsent: false });
        return this.next();
      case 'ended':
        return this.programEnded(event.end);
    }
  }

  private async converse(conversation: string): Promise<void> {
    if (conversation !== this.owned.conversation) {
      this.owned = { ...this.owned, conversation };
      await this.deps.list.put(this.owned);
    }
  }

  private async askUser(ask: HostAsk): Promise<void> {
    await this.deps.asks.open(this.owned.id, ask);
    await this.deps.events.record({ kind: 'needs-user', ask: ask.id, type: ask.kind, text: ask.text, options: ask.options });
    await this.enter('waiting');
  }

  /** After an ask closed: the turn works again unless another ask is open, and with no turn the next one starts. */
  private async goOn(): Promise<void> {
    const { running } = await this.deps.events.conversation();
    if (running === undefined) {
      await this.next();
    } else if (this.driven !== undefined && (await this.openAsks()).length === 0) {
      await this.enter('working');
    }
  }

  private async programEnded(end: ShellEnd): Promise<void> {
    const { fault } = this;
    this.driven = undefined;
    this.stopping = false;
    this.fault = undefined;
    const cut = await this.cutTurn(this.closing ? CLOSED : { result: 'failed', error: fault ?? `the AI CLI ${endText(end)}` });
    await this.enter('ended');
    // Each such lap has used up a message, so a program that always dies is started no more often than it was asked to.
    if (cut || fault !== undefined || this.left !== undefined) {
      await this.next();
    }
  }

  /** Closes the asks and the turn of a program that is gone; whether a turn ran. */
  private async cutTurn({ result, error }: TurnCut): Promise<boolean> {
    await this.closeAsks({ outcome: 'lost' });
    const { running } = await this.deps.events.conversation();
    if (running === undefined) {
      return false;
    }
    await this.deps.events.record({ kind: 'turn-end', result, usage: undefined, error, unsent: false });
    return true;
  }

  private async openAsks(): Promise<readonly OpenAsk[]> {
    return (await this.deps.asks.openAsks()).filter(({ session }) => session === this.owned.id);
  }

  private async closeAsks(closing: AskClosing): Promise<void> {
    for (const { ask } of await this.openAsks()) {
      await this.closeAsk(ask, closing);
    }
  }

  private async closeAsk(ask: string, closing: AskClosing): Promise<void> {
    if (await this.deps.asks.close(this.owned.id, ask, closing)) {
      await this.deps.events.record({ kind: 'answered', ask, closing });
    }
  }

  /** Records that the session is in `state` now; a state that takes no message is recorded only when it is new. */
  private async enter(state: HeadlessState, took: readonly number[] = []): Promise<void> {
    if (took.length > 0 || state !== this.state) {
      await this.deps.events.record({ kind: 'state', state, took });
      this.state = state;
    }
  }
}
