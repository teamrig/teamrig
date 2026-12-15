import { changedFrame, helloFrame, movedDocuments, type DocumentRevision, type EventFrame } from '../interface/index.ts';
import type { Clock, Sleep } from '../core/lock.ts';
import { SECURITY_HEADERS, textAnswer, type Route } from './app.ts';
import type { StreamSink } from './listener.ts';

/** Where `GET /api/events` follows a team. */
export const EVENTS_PATH = '/api/events';

/** The longest a stream goes without a byte: a comment line then, so no proxy or browser drops a quiet stream. */
export const KEEPALIVE_MS = 25_000;

/** One followed query's looks at its files: the code `teamrig events` runs, behind a port so serve holds none of it. */
export interface FollowLooks {
  /** Whether a look is due now: a folder told of a change, a folder cannot be watched, or the fallback wait is up. */
  due(): boolean;
  /** Every followed document's revision now. */
  look(): Promise<readonly DocumentRevision[]>;
  /** Stops watching the folders. */
  close(): void;
}

/**
 * What a follow's query came to: the looks to share, or why it is refused, in the words `teamrig events` says it in
 * (`usage` for a query it cannot take, `refused` for one it will not serve).
 */
export type FollowOutcome =
  | { readonly kind: 'looks'; readonly looks: FollowLooks }
  | { readonly kind: 'usage'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string };

/** A follow refused before any stream starts. */
type FollowRefusal = Exclude<FollowOutcome, { readonly kind: 'looks' }>;

/** What a query is followed by: its shared watcher, or why it is refused. */
type Watched = { readonly kind: 'watcher'; readonly watcher: Watcher } | FollowRefusal;

/** Opens the looks of a query, checked as `teamrig events` checks its flags. */
export type OpenFollow = (query: URLSearchParams) => Promise<FollowOutcome>;

/** What the events side is built from. */
export interface EventsParts {
  readonly open: OpenFollow;
  readonly sleep: Sleep;
  readonly clock: Clock;
  /** How long a watcher waits between two looks; every change inside one wait is one frame. */
  readonly passMs: number;
}

const STREAM_HEADERS: Readonly<Record<string, string>> = {
  ...SECURITY_HEADERS,
  'cache-control': 'no-store',
  'content-type': 'text/event-stream; charset=utf-8',
};

/** A frame as one server-sent event: its JSON on one `data` line, as `teamrig events --json` writes it on one line. */
function eventOf(frame: EventFrame): string {
  return `data: ${JSON.stringify(frame)}\n\n`;
}

/**
 * One query's watcher, shared by every page following it (docs/design/serve.md, Events). It looks only while a page
 * follows: the first follower starts it and the last one's leaving stops it, so an idle service looks at nothing. A
 * follower gets `hello` with the revisions held, then the `changed` frames every follower gets. A look that fails
 * ends every follower's stream, since its reason may hold register text; the page follows again and is answered anew.
 */
class Watcher {
  readonly #looks: FollowLooks;
  readonly #parts: EventsParts;
  readonly #stopped: () => void;
  readonly #followers = new Set<StreamSink>();
  #held: readonly DocumentRevision[] | undefined;
  #running = false;
  #stopping = false;
  #lastWriteAt = 0;

  constructor(looks: FollowLooks, parts: EventsParts, stopped: () => void) {
    this.#looks = looks;
    this.#parts = parts;
    this.#stopped = stopped;
  }

  /** Whether the watcher stopped: it takes no follower again, and the route opens a new one in its place. */
  get stopped(): boolean {
    return this.#stopping;
  }

  /**
   * Adds a follower; the function returned takes it away. A follower that comes after the watcher stopped, between
   * the route's answer and the stream's start, has its stream ended at once, and the page follows again.
   */
  follow(sink: StreamSink): () => void {
    if (this.#stopping) {
      sink.end();
      return () => undefined;
    }
    this.#followers.add(sink);
    if (this.#held !== undefined) {
      sink.write(eventOf(helloFrame(this.#held)));
    }
    if (!this.#running) {
      this.#running = true;
      void this.#run();
    }
    return () => {
      this.#followers.delete(sink);
      if (this.#followers.size === 0) {
        this.#stop();
      }
    };
  }

  async #run(): Promise<void> {
    try {
      this.#held = await this.#looks.look();
      this.#lastWriteAt = this.#parts.clock.now();
      const hello = eventOf(helloFrame(this.#held));
      this.#followers.forEach((sink) => sink.write(hello));
      while (!this.#stopping) {
        await this.#parts.sleep(this.#parts.passMs);
        if (this.#stopping) {
          break;
        }
        await this.#pass();
      }
    } catch {
      const ended = [...this.#followers];
      this.#followers.clear();
      this.#stop();
      ended.forEach((sink) => sink.end());
    } finally {
      this.#looks.close();
    }
  }

  async #pass(): Promise<void> {
    if (this.#looks.due()) {
      const revisions = await this.#looks.look();
      const frame = changedFrame(movedDocuments(this.#held ?? [], revisions));
      this.#held = revisions;
      if (frame !== undefined) {
        this.#broadcast(eventOf(frame));
        return;
      }
    }
    if (this.#parts.clock.now() - this.#lastWriteAt >= KEEPALIVE_MS) {
      this.#broadcast(': keepalive\n\n');
    }
  }

  #broadcast(text: string): void {
    this.#lastWriteAt = this.#parts.clock.now();
    this.#followers.forEach((sink) => sink.write(text));
  }

  #stop(): void {
    if (!this.#stopping) {
      this.#stopping = true;
      this.#stopped();
    }
  }
}

/**
 * `GET /api/events` (docs/design/serve.md, Events): a server-sent event stream with the frames `teamrig events
 * --json` writes, for the query's team and flags, one watcher per query however many pages follow it. A query
 * `events` would refuse is a 400 with its words, before any stream starts.
 */
export function eventsRoute(parts: EventsParts): Route {
  const watchers = new Map<string, Promise<Watched>>();
  const watcherOf = (key: string, query: URLSearchParams): Promise<Watched> => {
    const held = watchers.get(key);
    if (held !== undefined) {
      return held;
    }
    const opened = parts.open(query).then(
      (outcome): Watched => {
        if (outcome.kind !== 'looks') {
          watchers.delete(key);
          return outcome;
        }
        const watcher = new Watcher(outcome.looks, parts, () => {
          if (watchers.get(key) === opened) {
            watchers.delete(key);
          }
        });
        return { kind: 'watcher', watcher };
      },
      (error: unknown) => {
        watchers.delete(key);
        throw error;
      },
    );
    watchers.set(key, opened);
    return opened;
  };
  return async (request) => {
    if (request.method !== 'GET') {
      return textAnswer(405, 'GET only\n');
    }
    const key = keyOf(request.query);
    let outcome = await watcherOf(key, request.query);
    // A watcher whose last follower left while this request waited is out of the map: the next one is opened fresh.
    while (outcome.kind === 'watcher' && outcome.watcher.stopped) {
      outcome = await watcherOf(key, request.query);
    }
    const watched = outcome;
    switch (watched.kind) {
      case 'watcher':
        return { kind: 'stream', headers: STREAM_HEADERS, start: (sink) => watched.watcher.follow(sink) };
      case 'usage':
        return textAnswer(400, `${watched.message}\n`);
      case 'refused':
        return textAnswer(400, `REFUSED ${watched.message}\n`);
    }
  };
}

/** A query's key: its pairs in order of key, so two pages asking the same follow share one watcher. */
function keyOf(query: URLSearchParams): string {
  const sorted = new URLSearchParams(query);
  sorted.sort();
  return sorted.toString();
}
