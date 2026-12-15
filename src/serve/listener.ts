import type { GateRequest } from './gate.ts';

/** A request as the service reads it: what the gate judges, and nothing of its body (slice 1 reads none). */
export type ServeRequest = GateRequest;

/** Where a stream's frames go; `write` or `end` after the caller left does nothing. */
export interface StreamSink {
  write(text: string): void;
  /** Ends the stream from the service's side, as when what feeds it failed; the caller may follow again. */
  end(): void;
}

/**
 * The service's reply to one request: a whole answer, or a stream (server-sent events) that `start` feeds until the
 * caller leaves, when the function `start` returned is called to stop it.
 */
export type ServeReply =
  | { readonly kind: 'answer'; readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: string | Uint8Array }
  | { readonly kind: 'stream'; readonly headers: Readonly<Record<string, string>>; start(sink: StreamSink): () => void };

/** What the service does with each request. */
export type ServeHandler = (request: ServeRequest) => Promise<ServeReply>;

/** A listening socket: the port it took and how to close it. */
export interface Listening {
  readonly port: number;
  /** Stops listening and drops every open connection, streams included. */
  close(): Promise<void>;
}

/**
 * The service's listen socket, behind a port so the specs drive the service with no socket (docs/design/serve.md, The
 * shape). An adapter binds `127.0.0.1` alone, never another address.
 */
export interface LocalListener {
  /** Listens on `port` of 127.0.0.1, or on a free one for 0; rejects when the port is taken. */
  listen(port: number, handler: ServeHandler): Promise<Listening>;
}
