import { isRecord } from '../../../plugin-api/index.ts';

/**
 * The load stamp teamrig writes beside its OpenCode plugin. It is a stored file: `v` is its format, a field added at
 * any depth raises it, and a writer refuses one a newer teamrig wrote. The plugin's `setup` refreshes `at` and
 * `serverVersion` every time OpenCode loads it, so a stamp older than the running server is the signal that the plugin
 * did not load.
 */
export const LOAD_STAMP_FORMAT = 1;

export interface LoadStamp {
  readonly v: number;
  readonly at: string;
  readonly node: string;
  readonly serverVersion: string;
}

export type LoadStampRead =
  | { readonly kind: 'none' }
  | { readonly kind: 'newer'; readonly found: number }
  | { readonly kind: 'invalid'; readonly problem: string }
  | { readonly kind: 'read'; readonly stamp: LoadStamp };

/** The stamp as a person would read it, or why it cannot be read; a missing file is `none`. */
export function readLoadStamp(text: string | undefined): LoadStampRead {
  if (text === undefined || text.trim() === '') {
    return { kind: 'none' };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: 'invalid', problem: 'the load stamp is not JSON' };
  }
  if (!isRecord(value)) {
    return { kind: 'invalid', problem: 'the load stamp is not a JSON object' };
  }
  const version = value['v'];
  if (version !== undefined && (typeof version !== 'number' || !Number.isInteger(version) || version < 0)) {
    return { kind: 'invalid', problem: 'the load stamp has no whole format number' };
  }
  const found = typeof version === 'number' ? version : 0;
  if (found > LOAD_STAMP_FORMAT) {
    return { kind: 'newer', found };
  }
  const at = value['at'];
  const node = value['node'];
  const serverVersion = value['serverVersion'];
  if (typeof at !== 'string' || typeof node !== 'string' || typeof serverVersion !== 'string') {
    return { kind: 'invalid', problem: 'the load stamp needs at, node and serverVersion texts' };
  }
  return { kind: 'read', stamp: { v: found, at, node, serverVersion } };
}

/**
 * The text a setup writes: the node path it will start the launcher with, and no server version until the plugin loads
 * and fills it. A second setup run with the same node and an already empty server version keeps the old time, so it
 * changes nothing. It refuses to overwrite a stamp a newer teamrig wrote.
 */
export function writtenLoadStamp(current: string | undefined, node: string, now: string): { readonly ok: true; readonly text: string | undefined } | { readonly ok: false; readonly problem: string } {
  const read = readLoadStamp(current);
  if (read.kind === 'newer') {
    return { ok: false, problem: `the load stamp holds format v${read.found}; this teamrig writes v${LOAD_STAMP_FORMAT}. Update teamrig before writing.` };
  }
  if (read.kind === 'invalid') {
    return { ok: false, problem: read.problem };
  }
  const unchanged = read.kind === 'read' && read.stamp.v === LOAD_STAMP_FORMAT && read.stamp.node === node && read.stamp.serverVersion === '';
  const stamp: LoadStamp = { v: LOAD_STAMP_FORMAT, at: unchanged && read.kind === 'read' ? read.stamp.at : now, node, serverVersion: '' };
  const text = `${JSON.stringify(stamp, null, 2)}\n`;
  return { ok: true, text: current === text ? undefined : text };
}
