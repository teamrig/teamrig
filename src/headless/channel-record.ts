import { isNonNegativeInteger } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import { isWireValue } from '../core/wire-mac.ts';
import type { ServeRecordStore } from '../serve/record.ts';

/**
 * Where the team's headless runner takes its orders and the key they are signed with (TeamPaths.headlessKey, T7985).
 * The file is user-only and a secret to the guards: who holds the key can give every session of the team an order.
 */
export interface RunnerRecord {
  readonly port: number;
  readonly pid: number;
  /** The teamrig version that runs it. */
  readonly version: string;
  /** This start's key, new each time. */
  readonly key: string;
}

const HIGHEST_PORT = 65_535;

/** The record as one JSON line. */
export function runnerRecordText({ port, pid, version, key }: RunnerRecord): string {
  return `${JSON.stringify({ port, pid, version, key })}\n`;
}

/** The record the text holds; undefined for a torn or hand-edited one, which reads as no runner. */
export function parseRunnerRecord(text: string): RunnerRecord | undefined {
  const record = parseObject(text);
  if (record === undefined) {
    return undefined;
  }
  const { port, pid, version, key } = record;
  if (!isNonNegativeInteger(port) || port < 1 || port > HIGHEST_PORT || !isNonNegativeInteger(pid) || pid < 1) {
    return undefined;
  }
  return typeof version !== 'string' || typeof key !== 'string' || !isWireValue(key) ? undefined : { port, pid, version, key };
}

/** Removes the record only while it still holds `key`, so a runner that ends never removes its successor's. */
export async function removeOwnRecord(store: Pick<ServeRecordStore, 'read' | 'remove'>, key: string): Promise<void> {
  const text = await store.read();
  if (text !== undefined && parseRunnerRecord(text)?.key === key) {
    await store.remove();
  }
}
