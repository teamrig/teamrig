import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import type { Files } from '../core/files.ts';
import { errorMessage, isRecord, type JsonRecord } from '../core/guards.ts';
import { RefusedError } from './runtime.ts';

/**
 * The record of what `teamrig install` wrote into the person's own files (T7021, security conditions T6953 C1), kept
 * in the kit's home: `kit uninstall` takes out only what it names, never a line it finds by content alone, so a
 * person's own line equal to one install added stays. `deny` names, per file, the secret deny lines install added
 * there. Keys this release does not know are kept as they are on every write, so a record a newer release wrote keeps
 * its other parts. A missing record reads as empty; one that is not a JSON object, or whose `deny` is not an object of
 * string lists, is refused before anything is written.
 */

/** The record's file in the kit home. */
export function installRecordPath(kitHome: string): string {
  return join(kitHome, 'install-record.json');
}

/** What install wrote: per file, the deny lines it added; `rest` holds the keys this release does not read. */
export interface InstallRecord {
  readonly deny: ReadonlyMap<string, readonly string[]>;
  readonly rest: JsonRecord;
}

const DENY_KEY = 'deny';

/** The record, empty when there is none yet. */
export async function readInstallRecord(files: Files, path: string): Promise<InstallRecord> {
  const text = await files.read(path);
  if (text === undefined) {
    return { deny: new Map(), rest: {} };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new RefusedError(`${path} is not valid JSON (${errorMessage(error)}); nothing written`);
  }
  if (!isRecord(raw)) {
    throw new RefusedError(`${path} is not a JSON object; nothing written`);
  }
  const { [DENY_KEY]: denyRaw, ...rest } = raw;
  return { deny: denyOf(path, denyRaw), rest };
}

function denyOf(path: string, raw: unknown): ReadonlyMap<string, readonly string[]> {
  if (raw === undefined) {
    return new Map();
  }
  if (!isRecord(raw)) {
    throw new RefusedError(`${path}: ${DENY_KEY} is not a JSON object; nothing written`);
  }
  const deny = new Map<string, readonly string[]>();
  for (const [file, lines] of Object.entries(raw)) {
    if (!isStringList(lines)) {
      throw new RefusedError(`${path}: ${DENY_KEY} of ${file} is not a list of strings; nothing written`);
    }
    deny.set(file, lines);
  }
  return deny;
}

/** The record with one file's deny lines replaced, each once in first order; a file left with none drops out. */
export function withDenyLines(record: InstallRecord, file: string, lines: readonly string[]): InstallRecord {
  const deny = new Map(record.deny);
  if (lines.length === 0) {
    deny.delete(file);
  } else {
    deny.set(file, [...new Set(lines)]);
  }
  return { ...record, deny };
}

/** True when both records name the same deny lines, in the same order, for the same files; `rest` is never changed here. */
export function sameDenyLines(left: InstallRecord, right: InstallRecord): boolean {
  return left.deny.size === right.deny.size && [...left.deny].every(([file, lines]) => {
    const other = right.deny.get(file);
    return other !== undefined && other.length === lines.length && other.every((line, index) => line === lines[index]);
  });
}

/** Replaces the record atomically, the keys this release does not read kept as they were; no `deny` key when it names none. */
export async function writeInstallRecord(files: Files, path: string, record: InstallRecord): Promise<void> {
  const deny = record.deny.size === 0 ? {} : { [DENY_KEY]: Object.fromEntries(record.deny) };
  await files.write(path, formatConfig({ ...record.rest, ...deny }));
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
