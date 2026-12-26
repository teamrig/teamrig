import type { ShellEnd } from '../../core/shell-end.ts';
import type { SessionStart } from './session-launcher.ts';
import type { CallUsage } from './transcript-reader.ts';

/**
 * The driver port: how teamrig runs a session of the host with no terminal, over the host's own program (T7984). A
 * driver turns the core's few words into the host's protocol and tells only what the host said. The rest is the
 * core's: who may answer an ask, the number and time of an event, the record on disk, the messages waiting for a turn
 * to end, and whether a session is working, waiting or idle, which it reads from what it sent and was told.
 */

/** What a host can stop for and ask. */
export const ASK_KINDS = ['permission', 'question', 'plan', 'sign-in', 'error'] as const;
export type AskKind = (typeof ASK_KINDS)[number];

/** One thing the host asks, as it asked it. */
export interface HostAsk {
  /** Names the ask within its session: no other ask of the session, open or answered, has the same one. */
  readonly id: string;
  readonly kind: AskKind;
  /** What is asked, whole: for a permission the exact call it is for, so what was allowed can be checked later. */
  readonly text: string;
  /** The answers a question offers; empty when it offers none, and for every other kind. */
  readonly options: readonly string[];
}

/**
 * One answer to one ask. It holds for that ask alone: no word here allows a call for the rest of the session or for
 * good, or changes the call, so a driver never sends its host such an answer.
 */
export type AskAnswer =
  | { readonly kind: 'allow' }
  | { readonly kind: 'deny'; readonly reason: string | undefined }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'retry' }
  | { readonly kind: 'stop' };

/** The answers each kind of ask takes. A sign-in takes none: the person signs in with the host's own program. */
const TAKEN: Readonly<Record<AskKind, readonly AskAnswer['kind'][]>> = {
  permission: ['allow', 'deny'],
  question: ['text', 'deny'],
  plan: ['allow', 'deny'],
  'sign-in': [],
  error: ['retry', 'stop'],
};

/** Whether an ask of `kind` takes `answer`; a driver sends its host no answer this refuses. */
export function askTakes(kind: AskKind, answer: AskAnswer): boolean {
  return TAKEN[kind].includes(answer.kind);
}

/** What a driver tells of its session, in the order the host said it. */
export type DriverEvent =
  /** The host runs the conversation `conversation`: the id a later start resumes. Told once, before a turn's events. */
  | { readonly kind: 'started'; readonly conversation: string }
  /** The final text of the running turn. */
  | { readonly kind: 'answer'; readonly text: string }
  | { readonly kind: 'ask'; readonly ask: HostAsk }
  /** The host took back the open ask `id`, so no answer to it counts any more. */
  | { readonly kind: 'ask-gone'; readonly id: string }
  /** The turn ended; `usage` is what the host says the turn used, undefined when it does not say. */
  | { readonly kind: 'turn-end'; readonly result: 'completed' | 'interrupted'; readonly usage: CallUsage | undefined }
  | { readonly kind: 'turn-end'; readonly result: 'failed'; readonly usage: CallUsage | undefined; readonly error: string }
  /** The host's program ended, stopped or on its own. Told once, and nothing is told after it. */
  | { readonly kind: 'ended'; readonly end: ShellEnd };

/**
 * Whether what was sent reached the host: `refused` is known not to have reached it, `unknown` may have. The core
 * sends an `unknown` answer never again, so an allow is never given twice.
 */
export type DriverDelivery =
  | { readonly kind: 'delivered' }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'unknown'; readonly reason: string };

/** The host's program while it runs, as the core started it: a driver talks to it and never starts one itself. */
export interface DrivenProgram {
  /** Writes `text` to its input; rejects when the input is closed or the program is gone. */
  write(text: string): Promise<void>;
  /** Closes its input, by which most programs end on their own. */
  closeInput(): void;
  /** Ends it at once. */
  kill(): void;
  /** Each whole line it prints, without its line end; done when its output ends. */
  readonly lines: AsyncIterable<string>;
  readonly end: Promise<ShellEnd>;
}

/**
 * Starts the host's installed program with `args`. Which program that is, its folder and its environment are the
 * core's, so no driver can start another program or hand one a key; it rejects when the program cannot start.
 */
export type DrivenProgramStarter = (args: readonly string[]) => Promise<DrivenProgram>;

/** How a driven session starts: a tab's start without its first prompt, which is a `send`, and the project's folder. */
export interface DriverStart extends Omit<SessionStart, 'prompt'> {
  /** The folder the session works in, an absolute path. */
  readonly folder: string;
}

/** What the core hands a driver for one session. */
export interface DriverWiring {
  readonly program: DrivenProgramStarter;
  /** Takes each event as the host says it. It never throws, and a driver waits for nothing from it. */
  readonly tell: (event: DriverEvent) => void;
}

/** One running session. Each call may be made at any time: one that comes too late is `refused`, never thrown. */
export interface DrivenSession {
  /** Starts a turn on `text`. The core sends none while a turn runs. */
  send(text: string): Promise<DriverDelivery>;
  /** Hands `text` to the turn that runs. Omitted when the host takes no message during a turn. */
  sendNow?(text: string): Promise<DriverDelivery>;
  /** Stops the turn that runs, the session going on; its `turn-end` says `interrupted`. */
  interrupt(): Promise<DriverDelivery>;
  /** Answers the open ask `id`, once: an ask that is unknown, answered or gone, or does not take `answer`, is `refused`. */
  answer(id: string, answer: AskAnswer): Promise<DriverDelivery>;
  /** Ends the session's program; done once `ended` was told, at once when it already was. */
  stop(): Promise<void>;
}

export interface HostDriver {
  /**
   * Starts a session, or goes on in the one `start.resume` names. It rejects when the program cannot start, or when
   * a part of `start` is one the host cannot hold a headless session to, so none runs looser than its team asked.
   */
  start(start: DriverStart, wiring: DriverWiring): Promise<DrivenSession>;
}
