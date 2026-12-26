import { join } from 'node:path';
import { AgedLogFile, STATE_LOG_AGE, type AgedLogDeps, type RecordStays } from '../core/aged-log.ts';
import { assertWritable, parseJsonl, toJsonlLine, type JsonlParse } from '../core/jsonl.ts';
import { conversationAfter, HEADLESS_FORMAT, headlessEventOf, NO_CONVERSATION, redactedFact, type Conversation, type HeadlessEvent, type HeadlessFact } from './records.ts';

/** What is told of an event once it is on disk: enough to know there is something to read, and nothing it says. */
export interface EventNotice {
  readonly session: string;
  readonly seq: number;
  readonly kind: HeadlessEvent['kind'];
}

export interface EventLogDeps extends AgedLogDeps {
  /** Hides each secret in a text before it is stored (core/secrets.ts). */
  readonly redact: (text: string) => string;
  /** Told of each event after it is on disk, never before, so whoever is told can read it. It never throws. */
  readonly announce: (notice: EventNotice) => void;
}

export interface EventLogPaths {
  /** The folder of the sessions' event files (TeamPaths.headlessEvents). */
  readonly folder: string;
  /** The state archive, where events over 14 days old go. */
  readonly archive: string;
}

function eventsOf(parse: JsonlParse): readonly HeadlessEvent[] {
  return parse.records.map(({ record }) => headlessEventOf(record)).filter((event) => event !== undefined);
}

/**
 * The events that stay whatever their age: the last one, so the numbers never start over; every waiting message; and a
 * running turn's messages with the state that took them, since without that state a restart would send them again.
 */
export const staysInEventLog: RecordStays = (records) => {
  const events = records.map(headlessEventOf).filter((event) => event !== undefined);
  const { last, waiting, running } = events.reduce(conversationAfter, NO_CONVERSATION);
  const taking = running === undefined ? undefined : events.findLast((event) => event.kind === 'state' && event.took.length > 0);
  const staying = new Set([last, taking?.seq, ...waiting.map(({ seq }) => seq), ...(running ?? []).map(({ seq }) => seq)]);
  return (record) => {
    const event = headlessEventOf(record);
    return event !== undefined && staying.has(event.seq);
  };
};

/**
 * One headless session's events, `<session>.jsonl` (T7985). It alone gives an event its number and time, writes one at
 * a time, and announces it once it is on disk. Its one writer is the team's runner.
 */
export class EventLog {
  private readonly deps: EventLogDeps;
  private readonly session: string;
  private readonly log: AgedLogFile;
  /** Where the events on disk leave the session; undefined when the file must be read to know. */
  private known: Conversation | undefined;
  private lastWrite: Promise<unknown> = Promise.resolve();

  constructor(deps: EventLogDeps, paths: EventLogPaths, session: string) {
    this.deps = deps;
    this.session = session;
    const live = join(paths.folder, `${session}.jsonl`);
    this.log = new AgedLogFile(deps, { live, archive: paths.archive, name: `headless-events-${session}` }, STATE_LOG_AGE, undefined, staysInEventLog);
  }

  /** Where the session stands once every write asked for so far is done. */
  conversation(): Promise<Conversation> {
    return this.inOrder(() => this.standing());
  }

  /** Stores `fact` as the session's next event, secrets hidden, then announces it; rejects when it is not stored. */
  record(fact: HeadlessFact): Promise<HeadlessEvent> {
    return this.inOrder(async () => {
      const before = await this.standing();
      const event: HeadlessEvent = { ...redactedFact(fact, this.deps.redact), session: this.session, seq: before.last + 1, at: new Date(this.deps.clock.now()).toISOString() };
      // A failed append may still have reached the disk, so until this one succeeds only the file tells the next number.
      this.known = undefined;
      await this.log.append(toJsonlLine({ v: HEADLESS_FORMAT, ...event }));
      this.known = conversationAfter(before, event);
      this.deps.announce({ session: this.session, seq: event.seq, kind: event.kind });
      return event;
    });
  }

  /** Every event in place numbered above `seq`, oldest first, so a reader catches up from the last one it has. */
  async after(seq: number): Promise<readonly HeadlessEvent[]> {
    return eventsOf(parseJsonl((await this.log.read()) ?? '')).filter((event) => event.seq > seq);
  }

  private async standing(): Promise<Conversation> {
    if (this.known === undefined) {
      const parse = parseJsonl((await this.log.read()) ?? '');
      assertWritable(this.log.livePath, parse, HEADLESS_FORMAT);
      this.known = eventsOf(parse).reduce(conversationAfter, NO_CONVERSATION);
    }
    return this.known;
  }

  /** Runs `work` once all work asked for before it settled, whether that failed or not. */
  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const done = this.lastWrite.then(work);
    this.lastWrite = done.catch(() => undefined);
    return done;
  }
}
