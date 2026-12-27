// A home's own Ed25519 key, which its home id is the hash of. The private half is only ever in the operating system's
// credential store; the relay folder's home.json holds the public half, to tell a folder that was copied, or put over
// another home, from one that is not set up.

import type { KeyObject } from 'node:crypto';
import { join } from 'node:path';
import type { CredentialKeeper, CredentialStore } from '../core/credentials.ts';
import type { Files } from '../core/files.ts';
import { osErrorText } from '../core/guards.ts';
import { KIT_RELAY_FOLDER } from '../core/home.ts';
import type { Mutex } from '../core/lock.ts';
import { RELAY_PROBE_NAME, relayKeyNames } from './key-names.ts';
import { bytesField, readStateFile, stateFileText } from './state-file.ts';
import { fromBase64url, toBase64url } from './wire/base64url.ts';
import { ED25519_KEY_BYTES, homeId, privateKeyFromSeed, rawPublicKey } from './wire/keys.ts';

const HOME_FILE = 'home.json';
const HOME_FORMAT = 1;

/** The credential store's calls the relay's keys need: reading by name, and teamrig's own write and removal. */
export type KeyKeeper = Pick<CredentialStore, 'read'> & Pick<CredentialKeeper, 'write' | 'remove'>;

export interface HomeKey {
  readonly homeId: Uint8Array;
  readonly publicKey: Uint8Array;
  readonly privateKey: KeyObject;
}

export type HomeKeyState =
  | { readonly kind: 'ready'; readonly key: HomeKey }
  /** This home never made a key. */
  | { readonly kind: 'absent' }
  /**
   * The store works but does not hold this home's key: the folder was copied from another place or put over another
   * home, or the key was removed from the store. Either way this home cannot sign as the one home.json names.
   */
  | { readonly kind: 'keyless' }
  /** A newer teamrig wrote home.json. */
  | { readonly kind: 'newer'; readonly format: number }
  | { readonly kind: 'unreadable'; readonly reason: string }
  /** The store cannot be used now, which says nothing of whether it holds the key. */
  | { readonly kind: 'store-failed'; readonly reason: string };

export type HomeKeyCreation =
  | { readonly kind: 'created'; readonly key: HomeKey }
  /** Nothing was changed: this home has a key, or a home.json that a new key would write over blindly. */
  | { readonly kind: 'refused'; readonly state: Extract<HomeKeyState, { kind: 'ready' | 'newer' | 'unreadable' }> }
  | { readonly kind: 'failed'; readonly reason: string };

export interface HomeKeyDeps {
  readonly files: Pick<Files, 'read' | 'write' | 'makeFolder' | 'realPath'>;
  readonly kitHome: string;
  readonly credentials: KeyKeeper;
  readonly lock: Mutex;
  /** Random bytes fit to be a key. */
  random(bytes: number): Uint8Array;
}

export class HomeKeyStore {
  private readonly deps: HomeKeyDeps;
  private readonly path: string;

  constructor(deps: HomeKeyDeps) {
    this.deps = deps;
    this.path = join(deps.kitHome, KIT_RELAY_FOLDER, HOME_FILE);
  }

  async load(): Promise<HomeKeyState> {
    const read = await readStateFile(this.deps.files, this.path, HOME_FORMAT);
    if (read.kind !== 'read') {
      return read;
    }
    const publicKey = bytesField(read.record, 'publicKey', ED25519_KEY_BYTES);
    return publicKey === undefined ? { kind: 'unreadable', reason: 'it holds no public key' } : this.keyFor(publicKey);
  }

  /**
   * Makes this home's key: its first, or a new one for a keyless home, which is then a new home to every peer. The key
   * is in the store before home.json names it, and leaves the store again when home.json cannot be written.
   */
  async create(): Promise<HomeKeyCreation> {
    return this.deps.lock.run(async () => {
      const state = await this.load();
      switch (state.kind) {
        case 'ready':
        case 'newer':
        case 'unreadable':
          return { kind: 'refused', state };
        case 'store-failed':
          return { kind: 'failed', reason: state.reason };
        case 'absent':
        case 'keyless':
          return this.make();
      }
    });
  }

  private async make(): Promise<HomeKeyCreation> {
    const { files, kitHome, credentials } = this.deps;
    await files.makeFolder(kitHome);
    const { home: name } = await relayKeyNames(files, kitHome);
    const seed = this.deps.random(ED25519_KEY_BYTES);
    const key = homeKeyOf(seed);
    const written = await credentials.write(name, toBase64url(seed));
    if (written.kind === 'failed') {
      return written;
    }
    try {
      await files.write(this.path, stateFileText(HOME_FORMAT, { publicKey: toBase64url(key.publicKey) }));
    } catch (error) {
      const reason = `${this.path} could not be written: ${osErrorText(error)}`;
      const removed = await credentials.remove(name);
      return { kind: 'failed', reason: removed.kind === 'removed' ? reason : `${reason}; its key stays saved as ${name}: ${removed.reason}` };
    }
    return { kind: 'created', key };
  }

  private async keyFor(publicKey: Uint8Array): Promise<HomeKeyState> {
    const { files, kitHome, credentials } = this.deps;
    const { home: name } = await relayKeyNames(files, kitHome);
    const read = await credentials.read(name);
    switch (read.kind) {
      case 'failed':
        return { kind: 'store-failed', reason: read.reason };
      case 'missing':
        return this.withoutKey();
      case 'found': {
        const seed = fromBase64url(read.secret, ED25519_KEY_BYTES);
        if (seed === undefined) {
          return { kind: 'store-failed', reason: `what is saved as ${name} is no key teamrig wrote` };
        }
        const key = homeKeyOf(seed);
        return Buffer.from(key.publicKey).equals(publicKey) ? { kind: 'ready', key } : { kind: 'keyless' };
      }
    }
  }

  /** A store whose tool is not installed also answers `missing`, so only one that takes and gives up a probe has no key. */
  private async withoutKey(): Promise<HomeKeyState> {
    const { credentials } = this.deps;
    const written = await credentials.write(RELAY_PROBE_NAME, 'probe');
    if (written.kind === 'failed') {
      return { kind: 'store-failed', reason: written.reason };
    }
    // A probe left behind holds no secret and is written over by the next one.
    await credentials.remove(RELAY_PROBE_NAME);
    return { kind: 'keyless' };
  }
}

function homeKeyOf(seed: Uint8Array): HomeKey {
  const privateKey = privateKeyFromSeed(seed);
  const publicKey = rawPublicKey(privateKey);
  return { homeId: homeId(publicKey), publicKey, privateKey };
}
