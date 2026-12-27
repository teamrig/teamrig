// The JSON files the relay client keeps in the kit home's relay folder. Each names its format by number, so a kit that
// meets a file a newer one wrote leaves it alone instead of reading it wrong or writing over it.

import type { Files } from '../core/files.ts';
import { isNonNegativeInteger, isRecord, osErrorText, stringField, type JsonRecord } from '../core/guards.ts';
import { fromBase64url } from './wire/base64url.ts';

/** What a state file held. `unreadable`: it is there, but this process cannot read it or it is no file teamrig wrote. */
export type StateRead =
  | { readonly kind: 'absent' }
  | { readonly kind: 'read'; readonly record: JsonRecord }
  | { readonly kind: 'newer'; readonly format: number }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** Reads the state file at `path`, whose `format` this kit knows as `format`. */
export async function readStateFile(files: Pick<Files, 'read'>, path: string, format: number): Promise<StateRead> {
  let text: string | undefined;
  try {
    text = await files.read(path);
  } catch (error) {
    return { kind: 'unreadable', reason: osErrorText(error) };
  }
  if (text === undefined) {
    return { kind: 'absent' };
  }
  const record = recordOf(text);
  if (record === undefined) {
    return { kind: 'unreadable', reason: 'it holds no JSON object' };
  }
  const found = record['format'];
  if (isNonNegativeInteger(found) && found > format) {
    return { kind: 'newer', format: found };
  }
  return found === format ? { kind: 'read', record } : { kind: 'unreadable', reason: 'it names no format teamrig wrote' };
}

/** The sentence that tells the person why the state file at `path` is left alone. */
export function stateProblem(path: string, read: Extract<StateRead, { kind: 'newer' | 'unreadable' }>): string {
  return read.kind === 'newer' ? `${path} was written by a newer teamrig (format ${read.format})` : `${path} cannot be read: ${read.reason}`;
}

/** The text of a state file: its format first, then its fields. */
export function stateFileText(format: number, fields: JsonRecord): string {
  return `${JSON.stringify({ format, ...fields }, null, 2)}\n`;
}

/** The field's bytes, or undefined when it is absent or not exactly `length` bytes of canonical base64url. */
export function bytesField(record: JsonRecord, key: string, length: number): Uint8Array | undefined {
  const text = stringField(record, key);
  return text === undefined ? undefined : fromBase64url(text, length);
}

function recordOf(text: string): JsonRecord | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
