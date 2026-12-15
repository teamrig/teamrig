import { writeAtomic, type Files } from '../core/files.ts';
import { isNonNegativeInteger, isRecord } from '../core/guards.ts';
import type { Sleep } from '../core/lock.ts';
import { isProof, type Mint } from './credentials.ts';

/** What `<kit home>/serve.json` holds of the running service (docs/design/serve.md, The shape). */
export interface ServeRecord {
  readonly port: number;
  readonly pid: number;
  /** The start's token: a secret to the guards (T7185, C1). */
  readonly token: string;
  /** The teamrig version that started it. */
  readonly version: string;
}

/** Where the record lives: read it, and write it user-only from its creation (T7185, C3). */
export interface ServeRecordStore {
  /** The record's text, or undefined when there is none. */
  read(): Promise<string | undefined>;
  /** Replaces the record in one step with a file readable by the user alone from the moment it exists. */
  writePrivate(text: string): Promise<void>;
  /** Removes the record; false when it was gone already. */
  remove(): Promise<boolean>;
}

/** User-only: read and write for the owner, nothing for anyone else. */
const PRIVATE_MODE = 0o600;

/** The record at `path` on the real filesystem, written through a sibling created with {@link PRIVATE_MODE}. */
export function nodeServeRecordStore(path: string, files: Pick<Files, 'read' | 'remove'>, sleep: Sleep): ServeRecordStore {
  return {
    read: () => files.read(path),
    writePrivate: (text) => writeAtomic(path, text, sleep, PRIVATE_MODE),
    remove: () => files.remove(path),
  };
}

/** The record as one JSON line. */
export function serveRecordText(record: ServeRecord): string {
  return `${JSON.stringify({ port: record.port, pid: record.pid, token: record.token, version: record.version })}\n`;
}

/** The record the text holds; undefined for text that is not one (a torn or hand-edited file), so a start begins anew. */
export function parseServeRecord(text: string): ServeRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const { port, pid, token, version } = value;
  if (!isNonNegativeInteger(port) || port < 1 || port > 65_535 || !isNonNegativeInteger(pid) || pid < 1) {
    return undefined;
  }
  if (typeof token !== 'string' || token === '' || typeof version !== 'string') {
    return undefined;
  }
  return { port, pid, token, version };
}

/** What a start needs to tell whether a recorded service is the one it recorded. */
export interface ReuseChecks {
  /** Whether a process holds the pid. */
  alive(pid: number): boolean;
  /** The service's answer to `GET /proof?n=<nonce>` on the port, or undefined when nothing answers or it fails. */
  askProof(port: number, nonce: string): Promise<string | undefined>;
  /** A fresh nonce. */
  mint: Mint;
}

/**
 * The recorded service a second start may reuse, or undefined to start a new one with a new token (T7185, C4). The pid
 * must be alive and the port must answer a fresh nonce with its HMAC under the recorded token. A dead service's port
 * may have been taken by another local user, and a recycled pid proves nothing, so only the proof says the token's
 * holder is listening; a start that trusted less would open the browser at a stranger with a fresh open code.
 */
export async function reusableService(store: ServeRecordStore, checks: ReuseChecks): Promise<ServeRecord | undefined> {
  const text = await store.read();
  const record = text === undefined ? undefined : parseServeRecord(text);
  if (record === undefined || !checks.alive(record.pid)) {
    return undefined;
  }
  const nonce = checks.mint();
  const answer = await checks.askProof(record.port, nonce);
  return answer !== undefined && isProof(record.token, nonce, answer) ? record : undefined;
}
