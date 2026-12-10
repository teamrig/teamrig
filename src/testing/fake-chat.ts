import type { ChatBody, ChatPage, ChatPort, ChatReply, ChatSend, ChatStart } from '../plugin-api/index.ts';

/**
 * A chat connector held in memory (#2473): it records each body it is sent and answers each call as a spec sets it,
 * so every rule of the chat interface runs without a network. By default `start` is ready, each `send` is sent with
 * the next message id, and `poll` hands out the replies a spec queued, oldest first.
 */
export class FakeChat implements ChatPort {
  /** The bodies sent, in order. */
  readonly sent: ChatBody[] = [];
  /** Every body `send` was called with, whatever it answered: a spec counts these to prove there was no resend. */
  readonly attempts: ChatBody[] = [];
  /** How many times `start` ran. */
  starts = 0;
  private startAnswer: ChatStart = { kind: 'ready' };
  private readonly sendAnswers: ChatSend[] = [];
  private readonly queued: ChatReply[] = [];
  private nextId = 1;
  private cursorAt = 0;

  /** From now on, `start` answers `answer`. */
  startsWith(answer: ChatStart): this {
    this.startAnswer = answer;
    return this;
  }

  /** The next sends answer these, in order; after them, sends are sent again. */
  answersNext(...answers: ChatSend[]): this {
    this.sendAnswers.push(...answers);
    return this;
  }

  /** The user sends `reply`: the next poll past it hands it out. */
  receives(reply: ChatReply): this {
    this.queued.push(reply);
    return this;
  }

  /** The texts sent, in order. */
  texts(): string[] {
    return this.sent.map((body) => body.text);
  }

  readonly start = (): Promise<ChatStart> => {
    this.starts += 1;
    return Promise.resolve(this.startAnswer);
  };

  readonly send = (body: ChatBody): Promise<ChatSend> => {
    this.attempts.push(body);
    const answer = this.sendAnswers.shift();
    if (answer !== undefined && answer.kind !== 'sent') {
      return Promise.resolve(answer);
    }
    this.sent.push(body);
    const id = String(this.nextId);
    this.nextId += 1;
    return Promise.resolve(answer ?? { kind: 'sent', messageIds: [id] });
  };

  readonly poll = (cursor: string | undefined): Promise<ChatPage> => {
    const from = cursor === undefined ? this.cursorAt : Number(cursor);
    const replies = this.queued.slice(from);
    this.cursorAt = this.queued.length;
    return Promise.resolve({ replies, cursor: String(this.queued.length) });
  };
}
