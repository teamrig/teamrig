import { errorMessage } from '../core/guards.ts';
import { ID_PATTERN, ID_RULE } from '../core/ids.ts';
import type { DrivenProgramStarter, DriverDelivery, HostDriver } from '../ports/host/driver.ts';
import type { AskLog } from './ask-log.ts';
import type { EventLog } from './event-log.ts';
import { HeldSession, type AskReply, type MessageOutcome } from './held-session.ts';
import type { MessageFact } from './records.ts';
import type { OwnedSession, SessionList } from './session-list.ts';

export interface HeadlessRunnerDeps {
  readonly list: SessionList;
  readonly asks: AskLog;
  /** The event log of the session `id`. */
  readonly events: (id: string) => EventLog;
  /** The driver of the AI CLI `host`; undefined when that one has none. */
  readonly driver: (host: string) => HostDriver | undefined;
  /** Starts the program of `session`'s AI CLI, in its folder and with an environment built from a list. */
  readonly program: (session: OwnedSession) => DrivenProgramStarter;
  /** Told of a failure no caller waits for. It never throws. */
  readonly report: (problem: string) => void;
}

export type StartOutcome = { readonly kind: 'started' } | { readonly kind: 'refused'; readonly reason: string };

/**
 * The sessions of one team that run with no tab, and the orders they take (T7985). It keeps the list of them, so that
 * after a restart or an upgrade the next runner goes on in every conversation. Only the holder of the runner's lock
 * (TeamPaths.headlessLock) may make one, as nobody else writes the records.
 */
export class HeadlessRunner {
  private readonly deps: HeadlessRunnerDeps;
  private readonly held = new Map<string, HeldSession>();
  private retiring: Promise<void> | undefined;

  constructor(deps: HeadlessRunnerDeps) {
    this.deps = deps;
  }

  /** The sessions it owns now. A runner that owns none has nothing left to do. */
  get sessions(): readonly string[] {
    return [...this.held.keys()];
  }

  /**
   * Goes on in every session a former runner left, before any order is taken. One that cannot start is reported and
   * stays owned: its next message tries again. Rejects, with nothing started, for records a newer teamrig wrote.
   */
  async resume(): Promise<void> {
    const { sessions, damaged } = await this.deps.list.read();
    await this.deps.asks.openAsks();
    if (damaged) {
      this.deps.report('the list of sessions that run with no tab is damaged, so one of them may be missing: compare it with the team, and start again what is gone');
    }
    const opened = sessions.map(async (session) => {
      const reason = await this.hold(session).open();
      if (reason !== undefined) {
        this.deps.report(`session ${session.id} could not go on: ${reason}`);
      }
    });
    await Promise.all(opened);
  }

  /** Starts `session` and owns it from then on; when it cannot start, nothing of it stays but its events. */
  async start(session: OwnedSession): Promise<StartOutcome> {
    const { id } = session;
    if (!ID_PATTERN.test(id)) {
      return { kind: 'refused', reason: `"${id}" is not a session name (${ID_RULE})` };
    }
    if (this.retiring !== undefined) {
      return { kind: 'refused', reason: 'the runner is being replaced by a newer one; start the session again in a moment' };
    }
    if (this.held.has(id)) {
      return { kind: 'refused', reason: `session ${id} runs already` };
    }
    const held = this.hold(session);
    try {
      // Listed before it starts, so no crash leaves a session running that the next runner does not know.
      await this.deps.list.put(session);
    } catch (error) {
      this.held.delete(id);
      return { kind: 'refused', reason: `session ${id} could not be listed: ${errorMessage(error)}` };
    }
    const reason = await held.open();
    if (reason === undefined) {
      return { kind: 'started' };
    }
    await this.stop(id);
    return { kind: 'refused', reason };
  }

  /** Ends the session `id` for good, in mid-turn too; false when the runner does not own it. */
  async stop(id: string): Promise<boolean> {
    const held = this.held.get(id);
    if (held === undefined) {
      return false;
    }
    await held.close();
    await this.deps.list.remove(id);
    this.held.delete(id);
    return true;
  }

  /** Records `message` for the session `id`, to be sent once in its turn. */
  async message(id: string, message: MessageFact): Promise<MessageOutcome> {
    return this.held.get(id)?.message(message) ?? notOwned(id);
  }

  /** Hands the answer to one open ask on to the session `id`. Who may answer is for the caller to judge. */
  async answer(id: string, reply: AskReply): Promise<DriverDelivery> {
    return this.held.get(id)?.answer(reply) ?? notOwned(id);
  }

  /** Stops the running turn of the session `id`. */
  async interrupt(id: string): Promise<DriverDelivery> {
    return this.held.get(id)?.interrupt() ?? notOwned(id);
  }

  /**
   * Makes room for a newer runner: no session starts any more, each running turn ends, then its program. The list
   * stays, so the successor goes on in every one. Done when no program runs.
   */
  retire(): Promise<void> {
    this.retiring ??= Promise.all([...this.held.values()].map((held) => held.leave())).then(() => undefined);
    return this.retiring;
  }

  private hold(session: OwnedSession): HeldSession {
    const { list, asks, report } = this.deps;
    const held = new HeldSession(
      { list, asks, report, events: this.deps.events(session.id), driver: this.deps.driver(session.host), program: this.deps.program(session) },
      session,
    );
    this.held.set(session.id, held);
    return held;
  }
}

/** What an order for the session `id` gets from a runner that does not own it. */
export function notOwned(id: string): { readonly kind: 'refused'; readonly reason: string } {
  return { kind: 'refused', reason: `no session ${id} runs with no tab` };
}
