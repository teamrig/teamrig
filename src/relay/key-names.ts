// The names the relay's private keys have in the operating system's credential store. Every kit home of the machine
// shares that store, so a name starts with a hash of the kit home's own place: a folder copied elsewhere finds no key.

import { createHash } from 'node:crypto';
import { RELAY_CREDENTIAL_PREFIX } from '../core/credentials.ts';
import type { Files } from '../core/files.ts';
import { requireLength } from './wire/canonical.ts';
import { SEAL_KEY_BYTES } from './wire/envelope.ts';

const PLACE_HEX = 16;

/** Holds no key: written and removed again to learn whether the store works at all. */
export const RELAY_PROBE_NAME = `${RELAY_CREDENTIAL_PREFIX}probe`;

export interface RelayKeyNames {
  /** The home key's name. */
  readonly home: string;
  /** The name of the seal key with this id. */
  seal(id: Uint8Array): string;
}

/** The names for the kit home at `kitHome`, a folder that exists: its real path counts, so a link to it is the same home. */
export async function relayKeyNames(files: Pick<Files, 'realPath'>, kitHome: string): Promise<RelayKeyNames> {
  const place = await files.realPath(kitHome);
  if (place === undefined) {
    throw new Error(`${kitHome} is not there, so the relay's keys have no name yet`);
  }
  const start = `${RELAY_CREDENTIAL_PREFIX}${createHash('sha256').update(place).digest('hex').slice(0, PLACE_HEX)}`;
  return {
    home: `${start}-home`,
    seal(id) {
      requireLength('seal key id', id, SEAL_KEY_BYTES);
      return `${start}-seal-${Buffer.from(id).toString('hex')}`;
    },
  };
}
