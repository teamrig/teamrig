import type { GateRequest } from './gate.ts';

/** A request body as a route read it: its bytes, or why there are none to act on. */
export type BodyRead =
  | { readonly kind: 'read'; readonly bytes: Uint8Array }
  /** Past the route's cap, by its `Content-Length` or by the bytes that came. */
  | { readonly kind: 'too-large' }
  /** Not whole in the route's time, or the caller left. */
  | { readonly kind: 'failed' };

/**
 * A request as the service reads it: what the gate judges, and its body for a route to read once the gate let it
 * through. No body is read before then, so a caller the gate refuses never makes the service hold its bytes.
 */
export interface ServeRequest extends GateRequest {
  /** The body, at most `limit` bytes within `waitMs`; a second call answers as the first did. */
  readBody(limit: number, waitMs: number): Promise<BodyRead>;
  /** Aborted once the caller's connection closed before its answer was sent whole, so nobody reads the answer any more. */
  readonly left: AbortSignal;
}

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
