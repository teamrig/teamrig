// The X25519 keys this home's peers seal their mail to: a new one each week, the replaced ones kept until no mail sealed
// to them can still arrive. The private halves are only ever in the credential store; the relay folder's seal-keys.json
// holds the public halves, their order, and how far each peer has moved on.

import { createHash, type KeyObject } from 'node:crypto';
import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { instantField, isNonNegativeInteger, isRecord, osErrorText, recordField, type JsonRecord } from '../core/guards.ts';
import { KIT_RELAY_FOLDER } from '../core/home.ts';
import type { Clock, Mutex } from '../core/lock.ts';
import type { KeyKeeper } from './home-key.ts';
import { relayKeyNames } from './key-names.ts';
import type { SealKey } from './ports.ts';
import { bytesField, readStateFile, stateFileText } from './state-file.ts';
import { fromBase64url, toBase64url } from './wire/base64url.ts';
import { SEAL_KEY_BYTES } from './wire/envelope.ts';
import { HOME_ID_BYTES, rawX25519PublicKey, X25519_KEY_BYTES, x25519PrivateKey } from './wire/keys.ts';

const SEAL_KEYS_FILE = 'seal-keys.json';
const SEAL_KEYS_FORMAT = 1;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** A key is replaced once it is this old. */
const ROTATE_AFTER_MS = WEEK_MS;
/** The relay holds mail this long, so mail sealed to a key can arrive this long after the last peer moved off it. */
const RELAY_RETENTION_MS = WEEK_MS;

/** What the weekly upkeep came to. */
export interface SealKeyUpkeep {
  /** The key to announce, its private half read back from the store just now; undefined when this home holds none. */
  readonly current: SealKey | undefined;
  /** What could not be done, each a sentence for the person; the next upkeep tries it again. */
  readonly problems: readonly string[];
}

/** `unknown`: this home holds no such key, so its sender must seal again, to the current one. */
export type SealKeyLookup =
  | { readonly kind: 'held'; readonly privateKey: KeyObject }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'failed'; readonly reason: string };

export interface SealKeysDeps {
  readonly files: Pick<Files, 'read' | 'write' | 'realPath'>;
  readonly kitHome: string;
  /** The home the keys belong to: the key file of another home is not carried on. */
  readonly homeId: Uint8Array;
  readonly credentials: KeyKeeper;
  readonly lock: Mutex;
  readonly clock: Clock;
  /** Random bytes fit to be a key. */
  random(bytes: number): Uint8Array;
}

interface KeyEntry extends SealKey {
  /** Its place in the order the keys were made, never used again: a peer's progress is kept as one of these. */
  readonly number: number;
  readonly madeAt: number;
  /** When every peer was first seen to have sealed to a newer key. */
  readonly releasedAt?: number;
}

interface KeyState {
  /** Oldest first; the last is the current one. */
  readonly keys: readonly KeyEntry[];
  /** By peer home id in base64url, the number of the newest key it sealed to. */
  readonly sealedTo: ReadonlyMap<string, number>;
}

type StateLoad =
  /** `left`: the keys of the home that was here before, which nothing can use any more. */
  | { readonly kind: 'loaded'; readonly state: KeyState; readonly left: readonly SealKey[] }
  | { readonly kind: 'failed'; readonly reason: string };

const NO_KEYS: KeyState = { keys: [], sealedTo: new Map() };

/** The id an envelope names a seal key by: the start of its public key's SHA-256. */
export function sealKeyId(publicKey: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(publicKey).digest().subarray(0, SEAL_KEY_BYTES));
}

export class SealKeyStore {
  private readonly deps: SealKeysDeps;
  private readonly path: string;

  constructor(deps: SealKeysDeps) {
    this.deps = deps;
    this.path = join(deps.kitHome, KIT_RELAY_FOLDER, SEAL_KEYS_FILE);
  }

  /**
   * Makes the first key, or the next one when the current is a week old or gone from the store, and removes the
   * replaced ones that are done with. `peers` are the home ids trusted now: one left out by mistake loses the mail it
   * sealed to an older key, so a peer list that could not be read must not be passed as an empty one.
   */
  async upkeep(peers: readonly Uint8Array[]): Promise<SealKeyUpkeep> {
    return this.deps.lock.run(async () => {
      const load = await this.load();
      if (load.kind === 'failed') {
        return { current: undefined, problems: [load.reason] };
      }
      const { state, left } = load;
      const newest = state.keys.at(-1);
      const held = newest === undefined ? undefined : await this.lookUp(newest);
      if (held?.kind === 'failed') {
        return { current: undefined, problems: [held.reason] };
      }
      const usable = held?.kind === 'held' ? newest : undefined;
      const problems: string[] = [];
      const kept = await this.withoutFinished(released(state, peers, this.deps.clock.now()), problems);
      const made = usable === undefined || this.isDue(usable) ? await this.make((newest?.number ?? 0) + 1, problems) : undefined;
      const next: KeyState = made === undefined ? kept : { ...kept, keys: [...kept.keys, made] };
      const saved = await this.save(state, next, problems);
      for (const key of saved ? left : []) {
        await this.takeOut(key.id, problems);
      }
      if (made !== undefined && !saved) {
        await this.takeOut(made.id, problems);
      }
      const current = saved && made !== undefined ? made : usable;
      return { current: current === undefined ? undefined : { id: current.id, publicKey: current.publicKey }, problems };
    });
  }

  /** The private half of the key an envelope names. */
  async find(id: Uint8Array): Promise<SealKeyLookup> {
    const load = await this.load();
    if (load.kind === 'failed') {
      return load;
    }
    const entry = load.state.keys.find((key) => same(key.id, id));
    return entry === undefined ? { kind: 'unknown' } : this.lookUp(entry);
  }

  /**
   * Records that the peer knows the key with this id, by its verified mail or at pairing. Only a newer key than the one
   * on record counts, as mail can arrive late. Throws when the file cannot be read or written.
   */
  async sealedTo(peer: Uint8Array, id: Uint8Array): Promise<void> {
    await this.deps.lock.run(async () => {
      const load = await this.load();
      if (load.kind === 'failed') {
        throw new Error(load.reason);
      }
      const { state } = load;
      const number = state.keys.find((key) => same(key.id, id))?.number;
      const known = state.sealedTo.get(toBase64url(peer));
      if (number !== undefined && (known === undefined || number > known)) {
        await this.write({ ...state, sealedTo: new Map(state.sealedTo).set(toBase64url(peer), number) });
      }
    });
  }

  /** A clock that was wrong and then set right can put the making in the future: that key's age is not known, so it is due. */
  private isDue(key: KeyEntry): boolean {
    const age = this.deps.clock.now() - key.madeAt;
    return age >= ROTATE_AFTER_MS || age < 0;
  }

  /** The new key once the store holds its private half; nothing names it before the file does. */
  private async make(number: number, problems: string[]): Promise<KeyEntry | undefined> {
    const secret = this.deps.random(X25519_KEY_BYTES);
    const publicKey = rawX25519PublicKey(x25519PrivateKey(secret));
    const id = sealKeyId(publicKey);
    const written = await this.deps.credentials.write(await this.nameOf(id), toBase64url(secret));
    if (written.kind === 'failed') {
      problems.push(`no new seal key could be saved: ${written.reason}`);
      return undefined;
    }
    return { number, id, publicKey, madeAt: this.deps.clock.now() };
  }

  /** The state without the keys released a retention period ago; one the store does not give up stays listed. */
  private async withoutFinished(state: KeyState, problems: string[]): Promise<KeyState> {
    const now = this.deps.clock.now();
    const keys: KeyEntry[] = [];
    for (const key of state.keys) {
      const finished = key.releasedAt !== undefined && now - key.releasedAt >= RELAY_RETENTION_MS;
      if (!finished || !(await this.takeOut(key.id, problems))) {
        keys.push(key);
      }
    }
    return { ...state, keys };
  }

  /** True once the store no longer holds the key. The stores refuse to remove what is not there, which is as good. */
  private async takeOut(id: Uint8Array, problems: string[]): Promise<boolean> {
    const { credentials } = this.deps;
    const name = await this.nameOf(id);
    const removed = await credentials.remove(name);
    if (removed.kind === 'removed' || (await credentials.read(name)).kind === 'missing') {
      return true;
    }
    problems.push(`an old seal key stays saved as ${name}: ${removed.reason}`);
    return false;
  }

  private async lookUp(key: SealKey): Promise<SealKeyLookup> {
    const read = await this.deps.credentials.read(await this.nameOf(key.id));
    if (read.kind === 'failed') {
      return read;
    }
    const secret = read.kind === 'found' ? fromBase64url(read.secret, X25519_KEY_BYTES) : undefined;
    if (secret === undefined) {
      return { kind: 'unknown' };
    }
    const privateKey = x25519PrivateKey(secret);
    // Made again from the private half, so an edited file cannot have peers seal to someone else's key.
    return same(rawX25519PublicKey(privateKey), key.publicKey) ? { kind: 'held', privateKey } : { kind: 'unknown' };
  }

  private async nameOf(id: Uint8Array): Promise<string> {
    return (await relayKeyNames(this.deps.files, this.deps.kitHome)).seal(id);
  }

  private async load(): Promise<StateLoad> {
    const read = await readStateFile(this.deps.files, this.path, SEAL_KEYS_FORMAT);
    switch (read.kind) {
      case 'absent':
        return { kind: 'loaded', state: NO_KEYS, left: [] };
      case 'newer':
        return { kind: 'failed', reason: `${this.path} was written by a newer teamrig (format ${read.format})` };
      case 'unreadable':
        return { kind: 'failed', reason: `${this.path} cannot be read: ${read.reason}` };
      case 'read': {
        const home = bytesField(read.record, 'homeId', HOME_ID_BYTES);
        const state = stateOf(read.record);
        if (home === undefined || state === undefined) {
          return { kind: 'failed', reason: `${this.path} cannot be read: it does not hold the keys as teamrig writes them` };
        }
        return same(home, this.deps.homeId) ? { kind: 'loaded', state, left: [] } : { kind: 'loaded', state: NO_KEYS, left: state.keys };
      }
    }
  }

  /** False when the file could not be written; true, with nothing written, when there is nothing new to say. */
  private async save(before: KeyState, after: KeyState, problems: string[]): Promise<boolean> {
    if (this.textOf(before) === this.textOf(after)) {
      return true;
    }
    try {
      await this.write(after);
      return true;
    } catch (error) {
      problems.push(`${this.path} could not be written: ${osErrorText(error)}`);
      return false;
    }
  }

  private async write(state: KeyState): Promise<void> {
    await this.deps.files.write(this.path, this.textOf(state));
  }

  private textOf({ keys, sealedTo }: KeyState): string {
    return stateFileText(SEAL_KEYS_FORMAT, {
      homeId: toBase64url(this.deps.homeId),
      keys: keys.map(({ number, id, publicKey, madeAt, releasedAt }) => ({
        number,
        id: toBase64url(id),
        publicKey: toBase64url(publicKey),
        madeAt: new Date(madeAt).toISOString(),
        ...(releasedAt === undefined ? {} : { releasedAt: new Date(releasedAt).toISOString() }),
      })),
      sealedTo: Object.fromEntries(sealedTo),
    });
  }
}

/** The state with each replaced key marked released once every peer has moved past it, and only these peers' progress. */
function released(state: KeyState, peers: readonly Uint8Array[], now: number): KeyState {
  const names = peers.map(toBase64url);
  const newest = state.keys.at(-1);
  return {
    keys: state.keys.map((key) => {
      if (key.releasedAt !== undefined) {
        // A clock set back since then would otherwise hold the key until it catches up.
        return { ...key, releasedAt: Math.min(key.releasedAt, now) };
      }
      const passed = key !== newest && names.every((name) => (state.sealedTo.get(name) ?? 0) > key.number);
      return passed ? { ...key, releasedAt: now } : key;
    }),
    sealedTo: new Map([...state.sealedTo].filter(([name]) => names.includes(name))),
  };
}

function stateOf(record: JsonRecord): KeyState | undefined {
  const list = record['keys'];
  const progress = recordField(record, 'sealedTo');
  if (!Array.isArray(list) || progress === undefined) {
    return undefined;
  }
  const keys: KeyEntry[] = [];
  for (const item of list) {
    const key = entryOf(item);
    if (key === undefined || key.number <= (keys.at(-1)?.number ?? 0)) {
      return undefined;
    }
    keys.push(key);
  }
  const sealedTo = new Map<string, number>();
  for (const [name, number] of Object.entries(progress)) {
    if (!isNonNegativeInteger(number)) {
      return undefined;
    }
    sealedTo.set(name, number);
  }
  return { keys, sealedTo };
}

function entryOf(value: unknown): KeyEntry | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const number = value['number'];
  const id = bytesField(value, 'id', SEAL_KEY_BYTES);
  const publicKey = bytesField(value, 'publicKey', X25519_KEY_BYTES);
  const madeAt = instantField(value, 'madeAt');
  if (!isNonNegativeInteger(number) || id === undefined || publicKey === undefined || madeAt === undefined) {
    return undefined;
  }
  if (value['releasedAt'] === undefined) {
    return { number, id, publicKey, madeAt };
  }
  const releasedAt = instantField(value, 'releasedAt');
  return releasedAt === undefined ? undefined : { number, id, publicKey, madeAt, releasedAt };
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(b);
}
