import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import type { Files } from '../core/files.ts';
import { errorMessage, isRecord, type JsonRecord } from '../core/guards.ts';
import { KIT_INSTALL_RECORD } from '../core/home.ts';
import type { RecordedBlock } from '../git-hooks/hook-block.ts';
import type { ConfigPinChange } from '../ports/host/index.ts';
import { RefusedError } from './runtime.ts';

/**
 * The record of what `teamrig install` wrote into the person's own files (T7021, security conditions T6953 C1, C4),
 * kept in the kit's home: `kit uninstall` takes out only what it names, never a line it finds by content alone, so a
 * person's own line equal to one install added stays. `deny` names, per file, the secret deny lines install added
 * there; `hooks`, per git hook script, the block install put into it; `sandbox`, per host config file, each sandbox
 * setting install changed there with the value it had before (condition C6), so uninstall puts it back. Keys this release does not know are kept as they
 * are on every write, so a record a newer release wrote keeps its other parts. A missing record reads as empty; one
 * that is not a JSON object, or whose `deny`, `hooks` or `sandbox` is not of its shape, is refused before anything is written.
 */

/** The record's file in the kit home. */
export function installRecordPath(kitHome: string): string {
  return join(kitHome, KIT_INSTALL_RECORD);
}

/**
 * What install wrote: per file, the deny lines it added; per hook script, its block; per host config file, the
 * sandbox settings it changed, by key; `rest` holds the keys this release does not read.
 */
export interface InstallRecord {
  readonly deny: ReadonlyMap<string, readonly string[]>;
  readonly hooks: ReadonlyMap<string, RecordedBlock>;
  readonly sandbox: ReadonlyMap<string, readonly ConfigPinChange[]>;
  readonly rest: JsonRecord;
}

const DENY_KEY = 'deny';
const HOOKS_KEY = 'hooks';
const SANDBOX_KEY = 'sandbox';

/** A record that names nothing. */
export const EMPTY_INSTALL_RECORD: InstallRecord = { deny: new Map(), hooks: new Map(), sandbox: new Map(), rest: {} };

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
  const { [DENY_KEY]: denyRaw, [HOOKS_KEY]: hooksRaw, [SANDBOX_KEY]: sandboxRaw, ...rest } = raw;
  return { deny: denyOf(path, denyRaw), hooks: hooksOf(path, hooksRaw), sandbox: sandboxOf(path, sandboxRaw), rest };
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

/** Per host config file, each setting install changed: in the file as `{ "<key>": { "old": <value or null>, "new": <value> } }`. */
function sandboxOf(path: string, raw: unknown): ReadonlyMap<string, readonly ConfigPinChange[]> {
  if (raw === undefined) {
    return new Map();
  }
  if (!isRecord(raw)) {
    throw new RefusedError(`${path}: ${SANDBOX_KEY} is not a JSON object; nothing written`);
  }
  const sandbox = new Map<string, readonly ConfigPinChange[]>();
  for (const [file, keys] of Object.entries(raw)) {
    if (!isRecord(keys)) {
      throw new RefusedError(`${path}: ${SANDBOX_KEY} of ${file} is not a JSON object; nothing written`);
    }
    const changes: ConfigPinChange[] = [];
    for (const [key, change] of Object.entries(keys)) {
      const recorded = isRecord(change) ? { old: change['old'], new: change['new'] } : undefined;
      if (recorded === undefined || typeof recorded.new !== 'string' || (recorded.old !== null && typeof recorded.old !== 'string')) {
        throw new RefusedError(`${path}: ${SANDBOX_KEY} of ${file}, ${key} is not an old value (or null) and a new one; nothing written`);
      }
      changes.push({ key, old: recorded.old ?? undefined, new: recorded.new });
    }
    sandbox.set(file, changes);
  }
  return sandbox;
}

/**
 * The record with `changes` to one host config file added to what it names there, by key: a key install changed
 * before, and whose value it now finds still as it set it, keeps its first old value, so uninstall puts back the
 * person's value and never one install wrote. Recorded keys the run did not change stay.
 */
export function withSandboxChanges(record: InstallRecord, file: string, changes: readonly ConfigPinChange[]): InstallRecord {
  const byKey = new Map((record.sandbox.get(file) ?? []).map((change) => [change.key, change]));
  for (const change of changes) {
    const before = byKey.get(change.key);
    const old = before !== undefined && before.new === change.old ? before.old : change.old;
    byKey.set(change.key, { key: change.key, old, new: change.new });
  }
  const sandbox = new Map(record.sandbox);
  if (byKey.size === 0) {
    sandbox.delete(file);
  } else {
    sandbox.set(file, [...byKey.values()]);
  }
  return { ...record, sandbox };
}

/** The record with one host config file's sandbox changes dropped. */
export function withoutSandboxChanges(record: InstallRecord, file: string): InstallRecord {
  const sandbox = new Map(record.sandbox);
  sandbox.delete(file);
  return { ...record, sandbox };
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
 * Replaces the record atomically, the keys this release does not read kept as they were; no `deny`, `hooks` or
 * `sandbox` key when it names none.
 */
export async function writeInstallRecord(files: Files, path: string, record: InstallRecord): Promise<void> {
  const deny = record.deny.size === 0 ? {} : { [DENY_KEY]: Object.fromEntries(record.deny) };
  const hooks = record.hooks.size === 0 ? {} : { [HOOKS_KEY]: Object.fromEntries(record.hooks) };
  const sandbox = record.sandbox.size === 0 ? {} : { [SANDBOX_KEY]: Object.fromEntries([...record.sandbox].map(([file, changes]) => [file, sandboxKeys(changes)])) };
  await files.write(path, formatConfig({ ...record.rest, ...deny, ...hooks, ...sandbox }));
}

/** One file's changes as the record keeps them: by key, an old value never set written as null. */
function sandboxKeys(changes: readonly ConfigPinChange[]): JsonRecord {
  return Object.fromEntries(changes.map((change) => [change.key, { old: change.old ?? null, new: change.new }]));
}

/** True when the record names no deny line, no hook block, no sandbox change and no key this release does not read. */
export function namesNothing(record: InstallRecord): boolean {
  return record.deny.size === 0 && record.hooks.size === 0 && record.sandbox.size === 0 && Object.keys(record.rest).length === 0;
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
