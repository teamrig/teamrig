import { createHash, randomBytes } from 'node:crypto';
import type { Clock } from '../core/lock.ts';
import type {
  FetchedMail, MailAck, RelayChallenge, RelayRefusalCode, RelayResult, RelaySession, RelayTransport,
} from '../relay/ports.ts';
import { toBase64url } from '../relay/wire/base64url.ts';
import { WireError } from '../relay/wire/canonical.ts';
import { decodeEnvelope, type Envelope } from '../relay/wire/envelope.ts';
import { homeId } from '../relay/wire/keys.ts';
import { verifyLogin, type LoginStatement } from '../relay/wire/login.ts';

const CHALLENGE_LIFE_MS = 60_000;
const TOKEN_LIFE_MS = 60 * 60_000;

interface StoredCopy {
  /** The sender, epoch and seq: a post of the same three to one mailbox replaces the copy. */
  readonly key: string;
  readonly bytes: Uint8Array;
}

function answered<T>(value: T): RelayResult<T> {
  return { kind: 'answered', value };
}

function refused(code: RelayRefusalCode): { readonly kind: 'refused'; readonly code: RelayRefusalCode } {
  return { kind: 'refused', code };
}

function copyKey(from: Uint8Array, epoch: Uint8Array, seq: bigint): string {
  return `${toBase64url(from)} ${toBase64url(epoch)} ${seq}`;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('base64url');
}

function readEnvelope(bytes: Uint8Array): Envelope | undefined {
  try {
    return decodeEnvelope(bytes);
  } catch (error) {
    if (error instanceof WireError) {
      return undefined;
    }
    throw error;
  }
}

/**
 * A relay held in memory, keeping the contract's rules for logins, mailboxes and acknowledgements: registered homes
 * only, one copy per (from, to, epoch, seq), oldest first. It has no limits, so it never answers a limit's refusal.
 */
export class FakeRelay implements RelayTransport {
  readonly origin: string;
  private readonly clock: Clock;
  private readonly challenges = new Map<string, number>();
  private readonly tokens = new Map<string, { readonly home: string; readonly expiresAt: number }>();
  /** By the home id of its owner; a home with no entry is not admitted. */
  private readonly mailboxes = new Map<string, StoredCopy[]>();
  private outage: string | undefined;

  constructor(clock: Clock, origin: string = 'https://relay.example') {
    this.clock = clock;
    this.origin = origin;
  }

  /** From now on, the home with this public key is registered and has a mailbox. */
  admits(publicKey: Uint8Array): this {
    this.mailboxes.set(toBase64url(homeId(publicKey)), []);
    return this;
  }

  /** From now on, every call fails with `reason`, as an unreachable relay's does; undefined brings it back. */
  failsWith(reason: string | undefined): this {
    this.outage = reason;
    return this;
  }

  challenge(): Promise<RelayResult<RelayChallenge>> {
    return this.answer(() => {
      const challenge = new Uint8Array(randomBytes(32));
      const expiresAt = this.clock.now() + CHALLENGE_LIFE_MS;
      this.challenges.set(toBase64url(challenge), expiresAt);
      return answered({ challenge, expiresAt, versions: { min: 1, max: 1 } });
    });
  }

  login(statement: LoginStatement, signature: Uint8Array): Promise<RelayResult<RelaySession>> {
    return this.answer(() => {
      const challenge = toBase64url(statement.challenge);
      const goodUntil = this.challenges.get(challenge);
      this.challenges.delete(challenge);
      if (goodUntil === undefined || goodUntil <= this.clock.now()) {
        return refused('challenge');
      }
      if (statement.origin !== this.origin) {
        return refused('origin');
      }
      if (!verifyLogin(statement, signature)) {
        return refused('bad-signature');
      }
      const id = homeId(statement.publicKey);
      const home = toBase64url(id);
      if (!this.mailboxes.has(home)) {
        return refused('not-admitted');
      }
      const token = randomBytes(32).toString('base64url');
      const expiresAt = this.clock.now() + TOKEN_LIFE_MS;
      this.tokens.set(token, { home, expiresAt });
      return answered({ token, homeId: id, expiresAt });
    });
  }

  post(session: RelaySession, bytes: Uint8Array): Promise<RelayResult<{ readonly replaced: boolean }>> {
    return this.asHome<{ readonly replaced: boolean }>(session, (home) => {
      const envelope = readEnvelope(bytes);
      if (envelope === undefined) {
        return refused('malformed');
      }
      if (envelope.v !== 1) {
        return refused('version');
      }
      if (toBase64url(envelope.from) !== home) {
        return refused('not-sender');
      }
      const mailbox = this.mailboxes.get(toBase64url(envelope.to));
      if (mailbox === undefined) {
        return refused('no-mailbox');
      }
      const copy: StoredCopy = { key: copyKey(envelope.from, envelope.epoch, envelope.seq), bytes: Uint8Array.from(bytes) };
      const place = mailbox.findIndex((stored) => stored.key === copy.key);
      if (place === -1) {
        mailbox.push(copy);
      } else {
        mailbox.splice(place, 1, copy);
      }
      return answered({ replaced: place !== -1 });
    });
  }

  fetch(session: RelaySession, max: number = 100): Promise<RelayResult<FetchedMail>> {
    return this.asHome<FetchedMail>(session, (home) => {
      const mailbox = this.mailboxes.get(home) ?? [];
      const envelopes = mailbox.slice(0, max).map((copy) => Uint8Array.from(copy.bytes));
      return answered({ envelopes, more: mailbox.length > max });
    });
  }

  acknowledge(session: RelaySession, acks: readonly MailAck[]): Promise<RelayResult<{ readonly removed: number }>> {
    return this.asHome<{ readonly removed: number }>(session, (home) => {
      const mailbox = this.mailboxes.get(home) ?? [];
      const named = new Map(acks.map((ack) => [copyKey(ack.from, ack.epoch, ack.seq), toBase64url(ack.sha256)]));
      const kept = mailbox.filter((copy) => named.get(copy.key) !== sha256(copy.bytes));
      this.mailboxes.set(home, kept);
      return answered({ removed: mailbox.length - kept.length });
    });
  }

  private answer<T>(run: () => RelayResult<T>): Promise<RelayResult<T>> {
    return Promise.resolve(this.outage === undefined ? run() : { kind: 'failed', reason: this.outage });
  }

  /** Runs a call as the home its token was given to, or refuses the token. */
  private asHome<T>(session: RelaySession, run: (home: string) => RelayResult<T>): Promise<RelayResult<T>> {
    return this.answer(() => {
      const login = this.tokens.get(session.token);
      return login === undefined || login.expiresAt <= this.clock.now() ? refused('token') : run(login.home);
    });
  }
}
