import { randomBytes } from 'node:crypto';
import type { CounterStore, OpenResult, Peer, PeerStore, Position, Seal, SealHeader, SealKey } from '../relay/ports.ts';
import { toBase64url } from '../relay/wire/base64url.ts';
import { encodeFields, FieldReader, u16, u64, WireError } from '../relay/wire/canonical.ts';
import { EPHEMERAL_BYTES, EPOCH_BYTES, SEALED_MAX_BYTES, type Envelope, type UnsignedEnvelope } from '../relay/wire/envelope.ts';

/** The paired homes held in memory. */
export class FakePeers implements PeerStore {
  private readonly peers = new Map<string, Peer>();

  async list(): Promise<readonly Peer[]> {
    return [...this.peers.values()];
  }

  async find(homeId: Uint8Array): Promise<Peer | undefined> {
    return this.peers.get(toBase64url(homeId));
  }

  async save(peer: Peer): Promise<void> {
    this.peers.set(toBase64url(peer.homeId), peer);
  }

  async remove(homeId: Uint8Array): Promise<boolean> {
    return this.peers.delete(toBase64url(homeId));
  }
}

/** The counters held in memory. A new one stands for a store made anew: it has an epoch of its own. */
export class FakeCounters implements CounterStore {
  private readonly epoch = new Uint8Array(randomBytes(EPOCH_BYTES));
  private readonly sent = new Map<string, bigint>();
  private readonly taken = new Map<string, bigint>();

  async next(to: Uint8Array): Promise<Position> {
    const key = toBase64url(to);
    const seq = (this.sent.get(key) ?? 0n) + 1n;
    this.sent.set(key, seq);
    return { epoch: this.epoch, seq };
  }

  async highWater(from: Uint8Array, epoch: Uint8Array): Promise<bigint | undefined> {
    return this.taken.get(FakeCounters.key(from, epoch));
  }

  async raise(from: Uint8Array, position: Position): Promise<void> {
    const key = FakeCounters.key(from, position.epoch);
    const mark = this.taken.get(key);
    if (mark === undefined || position.seq > mark) {
      this.taken.set(key, position.seq);
    }
  }

  private static key(from: Uint8Array, epoch: Uint8Array): string {
    return `${toBase64url(from)} ${toBase64url(epoch)}`;
  }
}

/** What the fake seal binds a body to: the header, the seal key and the ephemeral key, in one byte string. */
function binding(header: SealHeader, sealKey: Uint8Array, ephemeral: Uint8Array): Uint8Array {
  return encodeFields([u16(header.v), header.from, header.to, header.epoch, u64(header.seq), u64(header.at), sealKey, ephemeral]);
}

/**
 * A seal that hides nothing: the body travels in the clear beside what it is bound to, so a spec can tell a wrong key
 * or a changed header from a good envelope without cryptography. It opens only what was sealed to a key it holds.
 */
export class FakeSeal implements Seal {
  private readonly held: readonly SealKey[];

  constructor(held: readonly SealKey[]) {
    this.held = held;
  }

  async seal(body: Uint8Array, to: SealKey, header: SealHeader): Promise<Pick<UnsignedEnvelope, 'sealKey' | 'ephemeral' | 'sealed'>> {
    const ephemeral = new Uint8Array(randomBytes(EPHEMERAL_BYTES));
    return { sealKey: to.id, ephemeral, sealed: encodeFields([binding(header, to.id, ephemeral), body]) };
  }

  async open(envelope: Envelope): Promise<OpenResult> {
    if (!this.held.some((key) => toBase64url(key.id) === toBase64url(envelope.sealKey))) {
      return { kind: 'refused', code: 'stale-key' };
    }
    try {
      const reader = new FieldReader(envelope.sealed);
      const bound = reader.field('binding', 0, SEALED_MAX_BYTES);
      const body = reader.field('body', 0, SEALED_MAX_BYTES);
      reader.end();
      const expected = binding(envelope, envelope.sealKey, envelope.ephemeral);
      return toBase64url(bound) === toBase64url(expected) ? { kind: 'opened', body } : { kind: 'refused', code: 'decrypt' };
    } catch (error) {
      if (error instanceof WireError) {
        return { kind: 'refused', code: 'decrypt' };
      }
      throw error;
    }
  }
}
