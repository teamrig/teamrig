import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { stringField } from '../core/guards.ts';
import { parseObject, recordVersion, VERSION_FIELD } from '../core/jsonl.ts';
import { LockBusyError, type Mutex } from '../core/lock.ts';
import { isKitChannel, type KitChannel } from './kit-release.ts';

/**
 * The person's choice whether a session start installs the newest verified release of a kit channel by itself
 * (`teamrig kit auto-update`, T6180): one record in the kit home, so it holds for that person on that machine, for
 * every team and every AI CLI. Off unless the record says on; only the person's own command writes it, as a settings
 * writer (src/core/settings-writers.ts), and it is among the install's read-only marked files between those writes.
 */

/** `auto-update.json`'s format; a field added to it raises this. */
export const KIT_AUTO_UPDATE_FORMAT = 1;

/** The record: `<kit home>/auto-update.json`. */
export function kitAutoUpdatePath(kitHome: string): string {
  return join(kitHome, 'auto-update.json');
}

/** What the person chose: off, or on for one channel. */
export type KitAutoUpdate = { readonly kind: 'off' } | { readonly kind: 'on'; readonly channel: KitChannel };

/** The record as read: a choice, or a record that is there but malformed, which reads as off and is said. */
export type KitAutoUpdateState = KitAutoUpdate | { readonly kind: 'malformed'; readonly path: string };

const OFF: KitAutoUpdate = { kind: 'off' };

/** The person's choice; no record is off, and a malformed one is told apart so the caller can say it reads as off. */
export async function readKitAutoUpdate(files: Pick<Files, 'read'>, kitHome: string): Promise<KitAutoUpdateState> {
  const path = kitAutoUpdatePath(kitHome);
  const text = await files.read(path);
  if (text === undefined) return OFF;
  const record = parseObject(text.trim());
  if (record === undefined || recordVersion(record) !== KIT_AUTO_UPDATE_FORMAT) return { kind: 'malformed', path };
  const on = record['on'];
  if (on === false) return OFF;
  const channel = stringField(record, 'channel');
  return on === true && channel !== undefined && isKitChannel(channel) ? { kind: 'on', channel } : { kind: 'malformed', path };
}

/** Two choices are the same. */
export function sameKitAutoUpdate(a: KitAutoUpdateState, b: KitAutoUpdate): boolean {
  return a.kind === b.kind && (a.kind !== 'on' || b.kind !== 'on' || a.channel === b.channel);
}

/** The record's text for a choice. */
function recordText(setting: KitAutoUpdate): string {
  const fields = setting.kind === 'on' ? { on: true, channel: setting.channel } : { on: false };
  return `${JSON.stringify({ [VERSION_FIELD]: KIT_AUTO_UPDATE_FORMAT, ...fields }, null, 2)}\n`;
}

/** What a write of the choice did. */
export type KitAutoUpdateWrite =
  | { readonly kind: 'written'; readonly previous: KitAutoUpdateState }
  | { readonly kind: 'unchanged' }
  /** Another process held the install lock past its wait; nothing written. */
  | { readonly kind: 'busy' };

/** The ports the write takes: the record is written under the kit home's install lock, which lifts its mark. */
export interface KitAutoUpdatePorts {
  readonly files: Files;
  readonly kitHome: string;
  readonly lock: Mutex;
}

/** Writes the choice under the install lock, unless the record already holds it. */
export async function writeKitAutoUpdate(ports: KitAutoUpdatePorts, setting: KitAutoUpdate): Promise<KitAutoUpdateWrite> {
  try {
    return await ports.lock.run(async () => {
      const previous = await readKitAutoUpdate(ports.files, ports.kitHome);
      if (sameKitAutoUpdate(previous, setting)) return { kind: 'unchanged' };
      await ports.files.write(kitAutoUpdatePath(ports.kitHome), recordText(setting));
      return { kind: 'written', previous };
    });
  } catch (error) {
    if (error instanceof LockBusyError) return { kind: 'busy' };
    throw error;
  }
}

/** How a line names a choice: `on, the preview channel`, `off`, or a malformed record read as off. */
export function kitAutoUpdateText(state: KitAutoUpdateState): string {
  switch (state.kind) {
    case 'on':
      return `on, the ${state.channel} channel`;
    case 'off':
      return 'off';
    case 'malformed':
      return `off (${state.path} is malformed, so it reads as off)`;
  }
}
