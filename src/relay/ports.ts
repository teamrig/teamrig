import type { Envelope, UnsignedEnvelope } from './wire/envelope.ts';
import type { LoginStatement } from './wire/login.ts';

/** The codes a relay refuses a call with (contract/protocol.md, The relay API). */
export type RelayRefusalCode =
  | 'malformed' | 'challenge' | 'bad-signature' | 'origin' | 'not-admitted' | 'rate-limited' | 'version' | 'token' | 'not-sender'
  | 'no-mailbox' | 'too-large' | 'quota' | 'mailbox-full' | 'sender-share' | 'storage-full';

/**
 * What a call to the relay came to: its answer, its refusal, or why there was none. A refusal whose code the contract
 * does not name is `failed`, as is a relay that cannot be reached: the caller keeps what it was sending either way.
 */
export type RelayResult<T> =
  | { readonly kind: 'answered'; readonly value: T }
  | { readonly kind: 'refused'; readonly code: RelayRefusalCode; /** Seconds, with a limit's refusal. */ readonly retryAfter?: number }
  | { readonly kind: 'failed'; readonly reason: string };

export interface RelayChallenge {
  readonly challenge: Uint8Array;
  /** By the relay's clock, in ms since 1970-01-01 UTC. */
  readonly expiresAt: number;
  /** The envelope versions this relay carries; never which one a peer reads, which the peer announces itself. */
  readonly versions: { readonly min: number; readonly max: number };
}

/** A login good for one home on one relay. The token is a secret: nothing prints it. */
export interface RelaySession {
  readonly token: string;
  readonly homeId: Uint8Array;
  readonly expiresAt: number;
}

export interface FetchedMail {
  /** Each envelope's exact bytes, oldest first: the acknowledgement and the receipt both hash these. */
  readonly envelopes: readonly Uint8Array[];
  /** The mailbox holds more than this answer. */
  readonly more: boolean;
}

/** Names one fetched copy. The relay removes it only while its bytes still hash to `sha256`. */
export interface MailAck {
  readonly from: Uint8Array;
  readonly epoch: Uint8Array;
  readonly seq: bigint;
  readonly sha256: Uint8Array;
}

/** One relay, reached by whatever carries the bytes. It never throws for what the relay or the network does. */
export interface RelayTransport {
  /** The relay's origin as this client dials it, the one a login signs. */
  readonly origin: string;
  challenge(): Promise<RelayResult<RelayChallenge>>;
  login(statement: LoginStatement, signature: Uint8Array): Promise<RelayResult<RelaySession>>;
  /** Posts one encoded envelope; `replaced` when it took the place of a copy with the same from, to, epoch and seq. */
  post(session: RelaySession, envelope: Uint8Array): Promise<RelayResult<{ readonly replaced: boolean }>>;
  /** The logged-in home's own mail. Fetching removes nothing. */
  fetch(session: RelaySession, max?: number): Promise<RelayResult<FetchedMail>>;
  acknowledge(session: RelaySession, acks: readonly MailAck[]): Promise<RelayResult<{ readonly removed: number }>>;
}

/** A home's X25519 public key others seal to, and the id an envelope's header names it by. */
export interface SealKey {
  readonly id: Uint8Array;
  readonly publicKey: Uint8Array;
}

/** A paired home, as this home trusts it. */
export interface Peer {
  readonly homeId: Uint8Array;
  /** The name the person gave it at pairing, shown in place of its id. */
  readonly label: string;
  /** Its raw Ed25519 public key; `homeId` is this key's hash. */
  readonly signingKey: Uint8Array;
  /** The newest seal key it announced: mail to it is sealed to no other. */
  readonly sealKey: SealKey;
  /** The envelope version it announced it reads. */
  readonly version: number;
}

/** The paired homes. Only the person's own pairing commands, and a peer's signed announcements, change them. */
export interface PeerStore {
  list(): Promise<readonly Peer[]>;
  find(homeId: Uint8Array): Promise<Peer | undefined>;
  /** Adds the peer, or replaces the one with its home id. */
  save(peer: Peer): Promise<void>;
  /** False when no peer has that id. */
  remove(homeId: Uint8Array): Promise<boolean>;
}

/** Where one envelope stands among those its sender sent one recipient. */
export interface Position {
  readonly epoch: Uint8Array;
  readonly seq: bigint;
}

/**
 * The counters that keep a seq from being used or taken twice. Each write is on disk before its promise resolves, and
 * a store made anew, as on a restored home, starts a new random epoch instead of counting from an old value.
 */
export interface CounterStore {
  /** Uses up and returns the next position for mail to `to`: never the same twice, even when the envelope is never sent. */
  next(to: Uint8Array): Promise<Position>;
  /** The highest seq taken from (`from`, `epoch`), or undefined when none was. */
  highWater(from: Uint8Array, epoch: Uint8Array): Promise<bigint | undefined>;
  /** Records that the seq was taken. A lower one than the mark changes nothing: the mark only rises. */
  raise(from: Uint8Array, position: Position): Promise<void>;
}

/** The clear header fields a seal binds, all but the two it makes or picks itself: the seal key's id and the ephemeral key. */
export type SealHeader = Pick<UnsignedEnvelope, 'v' | 'from' | 'to' | 'epoch' | 'seq' | 'at'>;

/** `stale-key`: sealed to a key this home no longer holds. `decrypt`: the seal is broken, or bound to another header. */
export type OpenResult = { readonly kind: 'opened'; readonly body: Uint8Array } | { readonly kind: 'refused'; readonly code: 'stale-key' | 'decrypt' };

/** Seals a body so only the recipient home opens it, and opens what was sealed to this home. */
export interface Seal {
  seal(body: Uint8Array, to: SealKey, header: SealHeader): Promise<Pick<UnsignedEnvelope, 'sealKey' | 'ephemeral' | 'sealed'>>;
  /** Opens an envelope whose signature the caller has already verified. */
  open(envelope: Envelope): Promise<OpenResult>;
}
