import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import type { Files } from '../core/files.ts';
import { errorMessage, isRecord, type JsonRecord } from '../core/guards.ts';
import type { RecordedBlock } from '../git-hooks/hook-block.ts';
import { RefusedError } from './runtime.ts';

/**
 * The record of what `teamrig install` wrote into the person's own files (T7021, security conditions T6953 C1, C4),
 * kept in the kit's home: `kit uninstall` takes out only what it names, never a line it finds by content alone, so a
 * person's own line equal to one install added stays. `deny` names, per file, the secret deny lines install added
 * there; `hooks`, per git hook script, the block install put into it. Keys this release does not know are kept as they
 * are on every write, so a record a newer release wrote keeps its other parts. A missing record reads as empty; one
 * that is not a JSON object, or whose `deny` or `hooks` is not of its shape, is refused before anything is written.
 */

/** The record's file in the kit home. */
export function installRecordPath(kitHome: string): string {
  return join(kitHome, 'install-record.json');
}

/**
 * What install wrote: per file, the deny lines it added; per hook script, its block; `rest` holds the keys this
 * release does not read.
 */
export interface InstallRecord {
  readonly deny: ReadonlyMap<string, readonly string[]>;
  readonly hooks: ReadonlyMap<string, RecordedBlock>;
  readonly rest: JsonRecord;
}

const DENY_KEY = 'deny';
const HOOKS_KEY = 'hooks';

/** A record that names nothing. */
export const EMPTY_INSTALL_RECORD: InstallRecord = { deny: new Map(), hooks: new Map(), rest: {} };

/** The record, empty when there is none yet. */
export async function readInstallRecord(files: Files, path: string): Promise<InstallRecord> {
  const text = await files.read(path);
  if (text === undefined) {
    return EMPTY_INSTALL_RECORD;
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
  const { [DENY_KEY]: denyRaw, [HOOKS_KEY]: hooksRaw, ...rest } = raw;
  return { deny: denyOf(path, denyRaw), hooks: hooksOf(path, hooksRaw), rest };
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

function hooksOf(path: string, raw: unknown): ReadonlyMap<string, RecordedBlock> {
  if (raw === undefined) {
    return new Map();
  }
  if (!isRecord(raw)) {
    throw new RefusedError(`${path}: ${HOOKS_KEY} is not a JSON object; nothing written`);
  }
  const hooks = new Map<string, RecordedBlock>();
  for (const [file, block] of Object.entries(raw)) {
    if (!isRecordedBlock(block)) {
      throw new RefusedError(`${path}: ${HOOKS_KEY} of ${file} is not a block's digest, created and newlineAdded; nothing written`);
    }
    hooks.set(file, { digest: block.digest, created: block.created, newlineAdded: block.newlineAdded });
  }
  return hooks;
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

/** The record with one hook script's block replaced; undefined drops the script out. */
export function withHookBlock(record: InstallRecord, file: string, block: RecordedBlock | undefined): InstallRecord {
  const hooks = new Map(record.hooks);
  if (block === undefined) {
    hooks.delete(file);
  } else {
    hooks.set(file, block);
  }
  return { ...record, hooks };
}

/** True when both records name the same deny lines, in the same order, for the same files; `rest` is never changed here. */
export function sameDenyLines(left: InstallRecord, right: InstallRecord): boolean {
  return left.deny.size === right.deny.size && [...left.deny].every(([file, lines]) => {
    const other = right.deny.get(file);
    return other !== undefined && other.length === lines.length && other.every((line, index) => line === lines[index]);
  });
}

/** True when both records name the same block for the same hook scripts. */
export function sameHookBlocks(left: InstallRecord, right: InstallRecord): boolean {
  return left.hooks.size === right.hooks.size && [...left.hooks].every(([file, block]) => {
    const other = right.hooks.get(file);
    return other !== undefined && other.digest === block.digest && other.created === block.created && other.newlineAdded === block.newlineAdded;
  });
}

/**
 * Replaces the record atomically, the keys this release does not read kept as they were; no `deny` or `hooks` key
 * when it names none.
 */
export async function writeInstallRecord(files: Files, path: string, record: InstallRecord): Promise<void> {
  const deny = record.deny.size === 0 ? {} : { [DENY_KEY]: Object.fromEntries(record.deny) };
  const hooks = record.hooks.size === 0 ? {} : { [HOOKS_KEY]: Object.fromEntries(record.hooks) };
  await files.write(path, formatConfig({ ...record.rest, ...deny, ...hooks }));
}

/** True when the record names no deny line, no hook block and no key this release does not read. */
export function namesNothing(record: InstallRecord): boolean {
  return record.deny.size === 0 && record.hooks.size === 0 && Object.keys(record.rest).length === 0;
}

/** Writes the record, or removes its file once it names nothing, so `kit uninstall` leaves no empty record behind. */
export async function saveInstallRecord(files: Files, path: string, record: InstallRecord): Promise<void> {
  if (namesNothing(record)) {
    await files.remove(path);
  } else {
    await writeInstallRecord(files, path, record);
  }
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isRecordedBlock(value: unknown): value is RecordedBlock {
  if (!isRecord(value)) {
    return false;
  }
  const { digest, created, newlineAdded } = value;
  return typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest) && typeof created === 'boolean' && typeof newlineAdded === 'boolean';
}
