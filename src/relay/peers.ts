// The paired homes, in the relay folder's peers.json, signed by this home's own key: a peer someone wrote into the file
// without that key, or a list copied from another home, is not trusted.

import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isNonNegativeInteger, isRecord, recordField, stringField, type JsonRecord } from '../core/guards.ts';
import { KIT_RELAY_FOLDER } from '../core/home.ts';
import type { Mutex } from '../core/lock.ts';
import type { HomeKey } from './home-key.ts';
import type { Peer, PeerStore } from './ports.ts';
import { bytesField, readStateFile, stateFileText, stateProblem } from './state-file.ts';
import { toBase64url } from './wire/base64url.ts';
import { encodeFields, requireLength, u16 } from './wire/canonical.ts';
import { SEAL_KEY_BYTES } from './wire/envelope.ts';
import { ED25519_KEY_BYTES, ED25519_SIGNATURE_BYTES, HOME_ID_BYTES, homeId, signBytes, verifyBytes, X25519_KEY_BYTES } from './wire/keys.ts';

const PEERS_FILE = 'peers.json';
const PEERS_FORMAT = 1;
/** Keeps this signature from ever verifying as a login's or an envelope's, which the same key makes. */
const PEERS_LABEL = 'teamrig relay v1 peers';
const MAX_VERSION = 0xffff;

/** The peers this home trusts. `untrusted`: the file is there, but this home's key did not sign what it says. */
export type PeersRead = { readonly kind: 'trusted'; readonly peers: readonly Peer[] } | { readonly kind: 'untrusted' };

export interface SignedPeersDeps {
  readonly files: Pick<Files, 'read' | 'write'>;
  readonly kitHome: string;
  readonly home: Pick<HomeKey, 'publicKey' | 'privateKey'>;
  readonly lock: Mutex;
}

/**
 * The peer store. An untrusted file reads as no peers, and the next save writes over it; one that cannot be read, or
 * that a newer teamrig wrote, makes each call throw. An older file put back whole still verifies, and brings back a peer
 * revoked since: keeping sessions out of the relay folder is the install guard's part.
 */
export class SignedPeers implements PeerStore {
  private readonly deps: SignedPeersDeps;
  private readonly path: string;

  constructor(deps: SignedPeersDeps) {
    this.deps = deps;
    this.path = join(deps.kitHome, KIT_RELAY_FOLDER, PEERS_FILE);
  }

  /** The peers, told apart from a file that is not to be trusted: what drops keys or mail for want of peers asks this. */
  async read(): Promise<PeersRead> {
    const read = await readStateFile(this.deps.files, this.path, PEERS_FORMAT);
    switch (read.kind) {
      case 'absent':
        return { kind: 'trusted', peers: [] };
      case 'newer':
      case 'unreadable':
        throw new Error(stateProblem(this.path, read));
      case 'read': {
        const peers = peersOf(read.record);
        const signature = bytesField(read.record, 'signature', ED25519_SIGNATURE_BYTES);
        return peers !== undefined && signature !== undefined && verifyBytes(this.deps.home.publicKey, signedBytes(peers), signature)
          ? { kind: 'trusted', peers }
          : { kind: 'untrusted' };
      }
    }
  }

  async list(): Promise<readonly Peer[]> {
    const read = await this.read();
    return read.kind === 'trusted' ? read.peers : [];
  }

  async find(id: Uint8Array): Promise<Peer | undefined> {
    return (await this.list()).find(isHome(id));
  }

  async save(peer: Peer): Promise<void> {
    requirePeer(peer);
    await this.deps.lock.run(async () => {
      const peers = await this.list();
      const known = peers.some(isHome(peer.homeId));
      await this.write(known ? peers.map((held) => (isHome(peer.homeId)(held) ? peer : held)) : [...peers, peer]);
    });
  }

  async remove(id: Uint8Array): Promise<boolean> {
    return this.deps.lock.run(async () => {
      const peers = await this.list();
      const left = peers.filter((peer) => !isHome(id)(peer));
      if (left.length === peers.length) {
        return false;
      }
      await this.write(left);
      return true;
    });
  }

  private async write(peers: readonly Peer[]): Promise<void> {
    const signature = signBytes(this.deps.home.privateKey, signedBytes(peers));
    await this.deps.files.write(this.path, stateFileText(PEERS_FORMAT, { peers: peers.map(jsonOf), signature: toBase64url(signature) }));
  }
}

function isHome(id: Uint8Array): (peer: Peer) => boolean {
  return (peer) => Buffer.from(peer.homeId).equals(id);
}

/** A peer whose id is not its key's hash would be found under one home's name and verified by another's key. */
function requirePeer(peer: Peer): void {
  if (!isHome(homeId(peer.signingKey))(peer)) {
    throw new Error("the peer's home id is not the hash of its signing key");
  }
  requireLength('seal key id', peer.sealKey.id, SEAL_KEY_BYTES);
  requireLength('seal key', peer.sealKey.publicKey, X25519_KEY_BYTES);
}

/** Each peer adds the same number of fields, so no two lists give the same bytes. */
function signedBytes(peers: readonly Peer[]): Uint8Array {
  const encoder = new TextEncoder();
  return encodeFields([
    encoder.encode(PEERS_LABEL),
    u16(PEERS_FORMAT),
    ...peers.flatMap(({ homeId: id, label, signingKey, sealKey, version }) => [
      id, encoder.encode(label), signingKey, sealKey.id, sealKey.publicKey, u16(version),
    ]),
  ]);
}

function jsonOf({ homeId: id, label, signingKey, sealKey, version }: Peer): JsonRecord {
  return {
    homeId: toBase64url(id),
    label,
    signingKey: toBase64url(signingKey),
    sealKey: { id: toBase64url(sealKey.id), publicKey: toBase64url(sealKey.publicKey) },
    version,
  };
}

function peersOf(record: JsonRecord): readonly Peer[] | undefined {
  const list = record['peers'];
  if (!Array.isArray(list)) {
    return undefined;
  }
  const peers: Peer[] = [];
  for (const item of list) {
    const peer = peerOf(item);
    if (peer === undefined) {
      return undefined;
    }
    peers.push(peer);
  }
  return peers;
}

function peerOf(value: unknown): Peer | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const signingKey = bytesField(value, 'signingKey', ED25519_KEY_BYTES);
  const id = bytesField(value, 'homeId', HOME_ID_BYTES);
  const label = stringField(value, 'label');
  const sealKey = recordField(value, 'sealKey') ?? {};
  const sealId = bytesField(sealKey, 'id', SEAL_KEY_BYTES);
  const publicKey = bytesField(sealKey, 'publicKey', X25519_KEY_BYTES);
  const version = value['version'];
  if (signingKey === undefined || id === undefined || label === undefined || sealId === undefined || publicKey === undefined) {
    return undefined;
  }
  return isNonNegativeInteger(version) && version <= MAX_VERSION
    ? { homeId: id, label, signingKey, sealKey: { id: sealId, publicKey }, version }
    : undefined;
}
