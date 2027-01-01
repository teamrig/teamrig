import { createHash } from 'node:crypto';
import nodeFs, { readFileSync, realpathSync, writeSync } from 'node:fs';
import { lstat, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * The kit launcher (T5278 design D, section 5): `<kit home>/bin/teamrig.mjs`, the one file every host's hook line and
 * every terminal's `teamrig` runs. A host trusts a hook line by its text, and this line names no version, so the
 * check moves here: before it runs a line of teamrig, it reads `current`, matches `current.json` against that
 * version's integrity list, keeps every path inside `versions/`, refuses a file in `dist/` the list does not name and a
 * node_modules outside `dist/node_modules`, and checks each listed file (C2). This walk keeps the code Node runs:
 * only `dist/` and a node_modules hold code Node loads, so an unlisted file elsewhere in the folder is no code this
 * launcher runs, and the walk lets it be. A failure, or a crash in the code it runs, ends with the exit the call's
 * event allows (C4): a guard event is blocked, never let through.
 *
 * The file is copied as it is from the client's `dist/kit/launcher.js`, so it imports only Node's own modules: it runs
 * before any teamrig code is checked. A spec holds what it repeats from teamrig's own modules (the record names, the
 * version form and the list hash) equal to them.
 */

/** The launcher's own words, read and taken off before the CLI's: which entry script runs, and the host event. */
export const ENTRY_FLAG = '--launcher-entry';
export const EVENT_FLAG = '--launcher-event';

/**
 * The entry scripts a hook or status line may name, by the word it names them with; `main` when it names none.
 * `statusline` is the status line's lean entry (T6808), which the status line launcher names for each refresh.
 */
export const LAUNCHER_ENTRIES: ReadonlyMap<string, string> = new Map([
  ['main', 'dist/cli/main.js'],
  ['guard-main', 'dist/cli/guard-main.js'],
  ['statusline', 'dist/statusline/entry-main.js'],
]);

/** Where the build writes the integrity list, relative to a version folder (client-integrity.ts CLIENT_MANIFEST). */
export const LIST_PATH = 'dist/integrity.json';

/** The speed cache's name in a version folder (C6). */
export const VERIFIED_NAME = '.verified';

/** A release version as `current` names it (release-version.ts): no path, no `..`, nothing but `x.y.z`. */
const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** True when `text` is a version `current` may name. */
export function isRelease(text: string): boolean {
  return RELEASE.test(text);
}

/**
 * The events that warn and go on when the install is broken (C4): a broken install must not wedge a session, and a
 * missed one of these lets no tool call through. PostToolUse goes on too, as the call already ran.
 */
const CONTEXT_EVENTS: ReadonlySet<string> = new Set(['SessionStart', 'Stop', 'SubagentStop', 'Notification', 'PreCompact', 'SessionEnd']);
const AFTER_TOOL_EVENT = 'PostToolUse';

/** One entry of a folder, as the launcher walks it: a link counts as `other`, never as what it names. */
export interface LauncherEntry {
  readonly name: string;
  readonly kind: 'file' | 'folder' | 'other';
}

/** What a file's stats say, which the speed cache compares (C6); `ino` is 0 where the file system gives none. */
export interface LauncherStat {
  readonly size: number;
  readonly mtimeMs: number;
  readonly ino: number;
}

/** The file system as the launcher reads it. Each read gives undefined, never a throw, for a missing path. */
export interface LauncherFiles {
  read(path: string): Promise<string | undefined>;
  realPath(path: string): Promise<string | undefined>;
  list(folder: string): Promise<readonly LauncherEntry[] | undefined>;
  stat(path: string): Promise<LauncherStat | undefined>;
  /** Writes by a temp file and a rename, so a reader sees the old text or the new, never half of one. */
  replace(path: string, text: string): Promise<void>;
}

/** How the install the launcher found compares with its records: the entry to run, or why none runs. */
export type InstallCheck = { readonly kind: 'intact'; readonly entry: string } | { readonly kind: 'broken'; readonly why: string };

/** The sha256 of a text with CRLF read as LF, as the build hashes each listed file (client-integrity.ts). */
export function textHash(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The list a version's `dist/integrity.json` holds, path to hash, or undefined when it is not one. */
export function parseList(text: string): ReadonlyMap<string, string> | undefined {
  const value = parseJson(text);
  const files = isRecord(value) ? value['files'] : undefined;
  if (!isRecord(files)) return undefined;
  const list = new Map<string, string>();
  for (const [path, hash] of Object.entries(files)) {
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return undefined;
    list.set(path, hash);
  }
  return list.size === 0 ? undefined : list;
}

/** True when `path` is `base` or below it; both are real paths. */
function isInside(base: string, path: string): boolean {
  const rest = relative(base, path);
  return rest === '' || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`));
}

/** Every path below `folder`, relative with `/`, and its kind; a link is listed, never followed. */
async function walk(files: LauncherFiles, folder: string, prefix: string): Promise<{ readonly path: string; readonly kind: LauncherEntry['kind'] }[]> {
  const entries = (await files.list(folder)) ?? [];
  const found: { path: string; kind: LauncherEntry['kind'] }[] = [];
  for (const entry of entries) {
    const path = `${prefix}${entry.name}`;
    found.push({ path, kind: entry.kind });
    if (entry.kind === 'folder') found.push(...(await walk(files, join(folder, entry.name), `${path}/`)));
  }
  return found;
}

/**
 * The one node_modules a version may hold: the build's copy of each runtime dependency (tools/build/vendor.ts), where
 * Node finds a dist file's bare import first. It sits in dist/, so each file in it must be listed like any other.
 */
export const VENDOR_FOLDER = 'dist/node_modules';

/**
 * True when a walked path is not the build's: a node_modules anywhere but VENDOR_FOLDER (one nested in it too, as Node
 * would load from it first), or, in dist/, a link, or a file the list does not name.
 */
function isStray(entry: { readonly path: string; readonly kind: LauncherEntry['kind'] }, list: ReadonlyMap<string, string>): boolean {
  const parts = entry.path.split('/');
  const vendored = entry.path === VENDOR_FOLDER || entry.path.startsWith(`${VENDOR_FOLDER}/`);
  if (parts.includes('node_modules') && (!vendored || parts.lastIndexOf('node_modules') !== 1)) return true;
  return entry.path.startsWith('dist/') && entry.path !== LIST_PATH && entry.kind !== 'folder' && (entry.kind !== 'file' || !list.has(entry.path));
}

/** The cached stats of the files the last full check found intact, for one list and one launcher (C6). */
interface Verified {
  readonly listHash: string;
  readonly launcherHash: string;
  readonly files: ReadonlyMap<string, LauncherStat>;
}

function statOf(value: unknown): LauncherStat | undefined {
  if (!isRecord(value)) return undefined;
  const { size, mtimeMs, ino } = value;
  return typeof size === 'number' && typeof mtimeMs === 'number' && typeof ino === 'number' ? { size, mtimeMs, ino } : undefined;
}

/** The speed cache, or undefined when it is missing, unreadable or partial: that means a full check, never a pass. */
export function parseVerified(text: string | undefined): Verified | undefined {
  const value = text === undefined ? undefined : parseJson(text);
  if (!isRecord(value) || typeof value['listHash'] !== 'string' || typeof value['launcherHash'] !== 'string' || !isRecord(value['files'])) return undefined;
  const files = new Map<string, LauncherStat>();
  for (const [path, entry] of Object.entries(value['files'])) {
    const parsed = statOf(entry);
    if (parsed === undefined) return undefined;
    files.set(path, parsed);
  }
  return { listHash: value['listHash'], launcherHash: value['launcherHash'], files };
}

function verifiedText(verified: Verified): string {
  return `${JSON.stringify({ listHash: verified.listHash, launcherHash: verified.launcherHash, files: Object.fromEntries(verified.files) })}\n`;
}

/** True when a file's stats now are the ones the cache holds: a nonzero inode must match too. */
function sameStat(cached: LauncherStat | undefined, now: LauncherStat): boolean {
  return cached !== undefined && cached.size === now.size && cached.mtimeMs === now.mtimeMs && (cached.ino === 0 || now.ino === 0 || cached.ino === now.ino);
}

/** The first few paths of a list, for a one-line reason. */
function firstPaths(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}

/**
 * Checks the install `kitHome` names as current (design D section 5, steps 1-5) and gives the entry script to run.
 * The stray-file walk runs on every call; only the per-file hashes may come from the speed cache, which a changed
 * list or launcher misses whole.
 */
export async function checkInstall(files: LauncherFiles, kitHome: string, entryPath: string, launcherHash: string): Promise<InstallCheck> {
  const version = await currentVersion(files, kitHome);
  if (version === undefined) return { kind: 'broken', why: 'no teamrig installed' };
  const record = parseJson((await files.read(join(kitHome, 'current.json'))) ?? '');
  if (!isRecord(record) || record['version'] !== version) return { kind: 'broken', why: 'install record changed' };
  return checkVersion(files, kitHome, version, record['listHash'], entryPath, launcherHash);
}

/** The version `current` names, or undefined when it names no plain release. */
async function currentVersion(files: LauncherFiles, kitHome: string): Promise<string | undefined> {
  const version = (await files.read(join(kitHome, 'current')))?.trim();
  return version !== undefined && isRelease(version) ? version : undefined;
}

/** Where the kit keeps a version's source record, beside its folder (kit-versions.ts kitSourcePath). */
export function keptSourcePath(kitHome: string, version: string): string {
  return `${join(kitHome, 'versions', version)}.source.json`;
}

/**
 * Checks a kept version as checkInstall checks current, against the list hash its source record holds. It is the way
 * out of a broken current: `teamrig kit use <version>` is the command that moves current, and it runs only through
 * this launcher, so without it a broken current would refuse its own fix.
 */
export async function checkKept(files: LauncherFiles, kitHome: string, version: string, entryPath: string, launcherHash: string): Promise<InstallCheck> {
  if (!isRelease(version)) return { kind: 'broken', why: `${version} is no release version` };
  const record = parseJson((await files.read(keptSourcePath(kitHome, version))) ?? '');
  if (!isRecord(record)) return { kind: 'broken', why: `${version} is not kept` };
  return checkVersion(files, kitHome, version, record['listHash'], entryPath, launcherHash);
}

/** Steps 2-5 for one version folder, its list's hash expected to be `listHash` as its record holds it. */
async function checkVersion(files: LauncherFiles, kitHome: string, version: string, listHash: unknown, entryPath: string, launcherHash: string): Promise<InstallCheck> {
  const versionFolder = join(kitHome, 'versions', version);
  const listText = await files.read(join(versionFolder, LIST_PATH));
  if (listText === undefined || listHash !== textHash(listText)) return { kind: 'broken', why: 'install record changed' };
  const list = parseList(listText);
  if (list === undefined) return { kind: 'broken', why: 'install record changed' };
  const versions = await files.realPath(join(kitHome, 'versions'));
  const realFolder = await files.realPath(versionFolder);
  const realEntry = await files.realPath(join(versionFolder, entryPath));
  if (versions === undefined || realFolder === undefined || realEntry === undefined || !isInside(versions, realFolder) || !isInside(realFolder, realEntry)) {
    return { kind: 'broken', why: 'teamrig files moved' };
  }
  const strays = await strayPaths(files, versionFolder, list);
  if (strays !== undefined) return { kind: 'broken', why: strays };
  return checkListed(files, versionFolder, list, { listHash: textHash(listText), launcherHash }, entryPath);
}

/** Step 4: the reason naming each path below `folder` that is not the build's (isStray), or undefined when none is. */
async function strayPaths(files: LauncherFiles, folder: string, list: ReadonlyMap<string, string>): Promise<string | undefined> {
  const strays = (await walk(files, folder, '')).filter((entry) => isStray(entry, list));
  return strays.length === 0 ? undefined : `teamrig files changed: ${firstPaths(strays.map((entry) => entry.path))} not in the list`;
}

/** What hashing the listed files found: the ones missing or changed, the stats of the rest, and whether any was read. */
interface ListedHashes {
  readonly changed: readonly string[];
  readonly stats: ReadonlyMap<string, LauncherStat>;
  readonly hashed: boolean;
}

/**
 * How many listed files are stat'ed or read at once. One at a time, a check of some 1,600 files waited on each stat in
 * turn (T7214); all at once, a cache miss would open every file together, and a refused open past the process's file
 * limit reads as a changed file, a broken install. 32 keeps both well apart.
 */
export const HASH_CONCURRENCY = 32;

/** `task` over every item, at most `limit` running at once, the results in the items' order. */
async function eachLimited<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  // One iterator the workers share: each takes the next item as it frees up.
  const queue = items.entries();
  const worker = async (): Promise<void> => {
    for (const [index, item] of queue) results[index] = await task(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** One listed file against its hash: its stats when intact, undefined when missing or changed, and whether it was read. */
async function hashOne(files: LauncherFiles, full: string, hash: string, cached: LauncherStat | undefined): Promise<{ readonly now: LauncherStat | undefined; readonly hashed: boolean }> {
  const now = await files.stat(full);
  if (now === undefined) return { now, hashed: false };
  if (sameStat(cached, now)) return { now, hashed: false };
  const text = await files.read(full);
  return { now: text !== undefined && textHash(text) === hash ? now : undefined, hashed: true };
}

/** Every listed file against its hash; a file whose stats `cached` holds unchanged is not read again (C6). */
async function hashListed(files: LauncherFiles, folder: string, list: ReadonlyMap<string, string>, cached: ReadonlyMap<string, LauncherStat>): Promise<ListedHashes> {
  const entries = [...list];
  const found = await eachLimited(entries, HASH_CONCURRENCY, ([path, hash]) => hashOne(files, join(folder, path), hash, cached.get(path)));
  const changed: string[] = [];
  const stats = new Map<string, LauncherStat>();
  entries.forEach(([path], index) => {
    const { now } = found[index] ?? { now: undefined };
    if (now === undefined) changed.push(path);
    else stats.set(path, now);
  });
  return { changed, stats, hashed: found.some((one) => one.hashed) };
}

/** The reason naming the listed files that are missing or changed. */
function changedWhy(changed: readonly string[]): string {
  return `teamrig files changed: ${firstPaths(changed)}`;
}

/** Step 5: every listed file against its hash, through the speed cache, then the cache written for the next call. */
async function checkListed(files: LauncherFiles, folder: string, list: ReadonlyMap<string, string>, keys: Omit<Verified, 'files'>, entryPath: string): Promise<InstallCheck> {
  const cachePath = join(folder, VERIFIED_NAME);
  const cached = parseVerified(await files.read(cachePath));
  const usable = cached !== undefined && cached.listHash === keys.listHash && cached.launcherHash === keys.launcherHash ? cached.files : new Map<string, LauncherStat>();
  const { changed, stats, hashed } = await hashListed(files, folder, list, usable);
  if (changed.length > 0) return { kind: 'broken', why: changedWhy(changed) };
  if (hashed) await files.replace(cachePath, verifiedText({ ...keys, files: stats })).catch(() => undefined);
  return { kind: 'intact', entry: join(folder, entryPath) };
}

/**
 * Why the launcher would refuse to run a copy of the built plugin `folder`, or undefined when it would run it: steps 4
 * and 5 against the folder's own list, every file hashed, no speed cache read or written. The CI smoke runs it on the
 * build (tools/ci/dist-smoke-cli.ts), so a release whose copy every launcher refuses, as 0.562.0's vendored
 * node_modules was, fails its checks instead of every install.
 */
export async function folderFault(files: LauncherFiles, folder: string): Promise<string | undefined> {
  const listText = await files.read(join(folder, LIST_PATH));
  const list = listText === undefined ? undefined : parseList(listText);
  if (list === undefined) return `${LIST_PATH} is missing or not a list of file hashes`;
  const strays = await strayPaths(files, folder, list);
  if (strays !== undefined) return strays;
  const { changed } = await hashListed(files, folder, list, new Map());
  return changed.length === 0 ? undefined : changedWhy(changed);
}

/** The launcher's reading of its words: its own two flags taken off, and the CLI's words that stay. */
export interface LauncherWords {
  readonly entry: string | undefined;
  readonly event: string | undefined;
  readonly rest: readonly string[];
}

/** Takes the launcher's own flags off the front of `words`; an entry word it does not know reads as undefined. */
export function readWords(words: readonly string[]): LauncherWords {
  let entry: string | undefined = LAUNCHER_ENTRIES.get('main');
  let event: string | undefined;
  let index = 0;
  while (index + 1 < words.length && (words[index] === ENTRY_FLAG || words[index] === EVENT_FLAG)) {
    const value = words[index + 1] ?? '';
    if (words[index] === ENTRY_FLAG) entry = LAUNCHER_ENTRIES.get(value);
    else event = value;
    index += 2;
  }
  return { entry, event, rest: words.slice(index) };
}

/** The exit a failed call ends with, and what it says (C4, with the owner's C5 default: a prompt is held back). */
export interface FailureExit {
  readonly code: 0 | 1 | 2;
  readonly note: string;
}

/**
 * The way out the refusal names: `kit use` of a kept version, the one command the launcher still runs on a broken
 * current (checkKept). `kept` lists the versions to name; undefined when they were not read, as after a crash.
 */
export function keptFix(kept: readonly string[] | undefined): string {
  if (kept === undefined) return 'run teamrig kit use <version> --yes naming a kept version (teamrig kit versions lists them)';
  if (kept.length === 0) return 'no other version is kept, so install teamrig again';
  return `run teamrig kit use <version> --yes naming a kept version: ${kept.join(', ')}`;
}

/** A release version's three numbers, to sort versions newest first. */
function releaseParts(version: string): readonly number[] {
  return version.split('.').map(Number);
}

function newerFirst(left: string, right: string): number {
  const [a, b] = [releaseParts(left), releaseParts(right)];
  return (b[0] ?? 0) - (a[0] ?? 0) || (b[1] ?? 0) - (a[1] ?? 0) || (b[2] ?? 0) - (a[2] ?? 0);
}

/** The kept versions but `current`'s, newest first: a release folder in `versions/` with its source record beside it. */
export async function keptVersions(files: LauncherFiles, kitHome: string): Promise<readonly string[]> {
  const entries = (await files.list(join(kitHome, 'versions'))) ?? [];
  const records = new Set(entries.filter((entry) => entry.kind === 'file').map((entry) => entry.name));
  const current = await currentVersion(files, kitHome);
  return entries
    .filter((entry) => entry.kind === 'folder' && isRelease(entry.name) && entry.name !== current && records.has(`${entry.name}.source.json`))
    .map((entry) => entry.name)
    .sort(newerFirst);
}

/** The version a shell `teamrig kit use <x.y.z> ...` names, the call checkKept may run on a broken current. */
export function keptVersionAsked(words: LauncherWords): string | undefined {
  const [command, verb, version] = words.rest;
  return command === 'kit' && verb === 'use' && version !== undefined && isRelease(version) ? version : undefined;
}

/**
 * The exit for a call that cannot run, or whose run crashed: a shell `teamrig` ends 1; a context event warns and goes
 * on; PostToolUse goes on and says redaction is off; every other hook event, an unknown one too, is blocked (2).
 */
export function failureExit(words: LauncherWords, why: string, kept?: readonly string[]): FailureExit {
  const fix = `teamrig: ${why}; ${keptFix(kept)}`;
  if (words.rest[0] !== 'hook') return { code: 1, note: fix };
  if (words.event !== undefined && CONTEXT_EVENTS.has(words.event)) return { code: 0, note: fix };
  if (words.event === AFTER_TOOL_EVENT) return { code: 0, note: `${fix}; secret redaction of this call's output is off` };
  return { code: 2, note: `${fix}; teamrig blocks this call until then` };
}

/** True when a hook call's own exit may reach the host as it is: 0 and 2 are the hook answers, anything else a crash. */
export function isHookAnswer(code: number): boolean {
  return code === 0 || code === 2;
}

/** Where a block's reason goes in a reply {@link BLOCK_REPLIES} holds. */
export const BLOCK_REASON_MARK = '@@teamrig-block-reason@@';

/** The replies that block a call: host id, then the host's own event name, to the text it reads, the mark for the reason. */
export type BlockReplies = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** The replies in the text the build writes; whatever does not read as one is left out, so exit 2 stays its block. */
export function parseBlockReplies(text: string): BlockReplies {
  const hosts = parseJson(text);
  const replies = new Map<string, ReadonlyMap<string, string>>();
  for (const [host, events] of Object.entries(isRecord(hosts) ? hosts : {})) {
    const byEvent = new Map<string, string>();
    for (const [event, reply] of Object.entries(isRecord(events) ? events : {})) {
      if (typeof reply === 'string' && reply.includes(BLOCK_REASON_MARK)) byEvent.set(event, reply);
    }
    replies.set(host, byEvent);
  }
  return replies;
}

/** Filled by the build from each shipped host's hook bridge (tools/build/block-replies-cli.ts); empty in a checkout. */
const BLOCK_REPLIES_JSON = '{}';
export const BLOCK_REPLIES: BlockReplies = parseBlockReplies(BLOCK_REPLIES_JSON);

/** The reply, the mark still in it, that blocks `event` on the host the words name; undefined where exit 2 is the block. */
function blockTemplate(replies: BlockReplies, hookWords: readonly string[], event: string | undefined): string | undefined {
  const at = hookWords.indexOf('--host');
  const host = at === -1 ? undefined : hookWords[at + 1];
  return host === undefined || event === undefined ? undefined : replies.get(host)?.get(event);
}

/** `template` saying `reason`: the mark sits inside a JSON string, so the reason goes in as one, its own quotes left off. */
function withReason(template: string, reason: string): string {
  return template.replaceAll(BLOCK_REASON_MARK, () => JSON.stringify(reason).slice(1, -1));
}

/** The reply that blocks a hook call on `event` for the host its words name; undefined where exit 2 is the block. */
export function blockReply(replies: BlockReplies, hookWords: readonly string[], event: string | undefined, reason: string): string | undefined {
  const template = blockTemplate(replies, hookWords, event);
  return template === undefined ? undefined : withReason(template, reason);
}

/** Whether `given` holds all `wanted` does, any text but a blank one standing where the mark does. */
function holds(wanted: unknown, given: unknown): boolean {
  if (typeof wanted === 'string' && wanted.includes(BLOCK_REASON_MARK)) return typeof given === 'string' && given.trim() !== '';
  if (!isRecord(wanted)) return wanted === given;
  return isRecord(given) && Object.entries(wanted).every(([key, value]) => holds(value, given[key]));
}

/**
 * Whether `output` is one whole refusal in the words of `template`, whatever its reason. A hook may add fields of its
 * own, such as a notice; half a reply, two replies, an allow and a refusal with no reason are none.
 */
export function isWholeBlock(template: string, output: string): boolean {
  const wanted = parseJson(template);
  return isRecord(wanted) && holds(wanted, parseJson(output));
}

/** The real file system, read as the launcher reads it. */
export const nodeLauncherFiles: LauncherFiles = {
  read: (path) => readFile(path, 'utf8').catch(() => undefined),
  realPath: (path) => realpath(path).catch(() => undefined),
  list: async (folder) => {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => undefined);
    return entries?.map((entry): LauncherEntry => ({ name: entry.name, kind: entry.isFile() ? 'file' : entry.isDirectory() ? 'folder' : 'other' }));
  },
  stat: async (path) => {
    const found = await lstat(path).catch(() => undefined);
    if (found === undefined || !found.isFile()) return undefined;
    const real = await stat(path);
    return { size: real.size, mtimeMs: real.mtimeMs, ino: real.ino };
  },
  replace: async (path, text) => {
    const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, text, 'utf8');
    await rename(temp, path);
  },
};

const STDOUT = 1;

/** The names of the one string encoding the watch on standard output reads. */
const UTF8_NAMES: ReadonlySet<unknown> = new Set(['utf8', 'utf-8']);

/** Writes `bytes` from `offset` on to the file `fd` and gives how many it took, as Node's `writeSync` does. */
export type WriteBytes = (fd: number, bytes: Uint8Array, offset: number) => number;

/**
 * Writes all of `text`, going on after a short write: half a reply is no answer a host can read, so a write that
 * takes nothing throws.
 */
export function writeWhole(write: WriteBytes, fd: number, text: string): void {
  const bytes = Buffer.from(text, 'utf8');
  for (let offset = 0; offset < bytes.length; ) {
    const written = write(fd, bytes, offset);
    if (written <= 0) throw new Error('the output takes no more');
    offset += written;
  }
}

/**
 * The bytes a `writeSync(fd, data, at, encoding)` that took `written` of them put out, copied, as the caller may reuse its
 * buffer; undefined for a form not read here, a string in an encoding but utf8 among them. For bytes, the fourth word is
 * a length, which `written` already keeps to.
 */
function bytesOut(data: unknown, at: unknown, encoding: unknown, written: number): Uint8Array | undefined {
  if (typeof data === 'string') return UTF8_NAMES.has(encoding ?? 'utf8') ? Buffer.from(data, 'utf8').subarray(0, written) : undefined;
  const from = at ?? 0;
  return data instanceof Uint8Array && typeof from === 'number' ? Buffer.from(data.subarray(from, from + written)) : undefined;
}

/**
 * Puts a watch on `fs.writeSync` and gives what it has written to standard output since: empty for nothing, undefined
 * once a write's bytes could not be told. The guard entry answers through it, as its process may end right after, and
 * `process.stdout.bytesWritten` counts none of that. The entry is its own module graph, so the watch sits on the one
 * `node:fs` both load; `share` hands it to named imports.
 */
export function watchStdoutWrites(fs: Pick<typeof nodeFs, 'writeSync'>, share: () => void): () => string | undefined {
  const chunks: (Uint8Array | undefined)[] = [];
  const watched = new Proxy(fs.writeSync, {
    apply: (target, self, args: Parameters<typeof fs.writeSync>): number => {
      const written = Reflect.apply(target, self, args);
      const [fd, data, at, encoding] = args;
      if (fd === STDOUT && written > 0) chunks.push(bytesOut(data, at, encoding, written));
      return written;
    },
  });
  Object.assign(fs, { writeSync: watched });
  share();
  return () => {
    const known = chunks.filter((chunk) => chunk !== undefined);
    return known.length === chunks.length ? Buffer.concat(known).toString('utf8') : undefined;
  };
}

/** What a run of the launcher needs from the process it runs in. */
export interface LauncherProcess {
  readonly argv: readonly string[];
  readonly kitHome: string;
  readonly launcherHash: string;
  readonly files: LauncherFiles;
  readonly blockReplies: BlockReplies;
  /** Hands the CLI its words (the launcher's own taken off) and imports the entry script. */
  run(entry: string, words: readonly string[]): Promise<void>;
  writeError(text: string): void;
  /** Writes a hook reply to standard output before it returns; throws when it cannot. */
  writeReply(text: string): void;
  /** All the entry has written to standard output: empty for nothing, undefined when it wrote but not all of it is known. */
  output(): string | undefined;
  /** Ends a hook call whose exit is no hook answer with `code` instead, crashes and exits on a guard event too. */
  onEnd(fix: (code: number) => number): void;
  exit(code: number): void;
}

/**
 * The install a call runs: current when intact; on a broken current, the kept version a shell `kit use <version>`
 * names, when that one is intact, so the command that moves current still runs. Any other call stays refused.
 */
async function runnable(host: LauncherProcess, words: LauncherWords, entry: string): Promise<InstallCheck> {
  const check = await checkInstall(host.files, host.kitHome, entry, host.launcherHash);
  const asked = keptVersionAsked(words);
  if (check.kind === 'intact' || asked === undefined) return check;
  const kept = await checkKept(host.files, host.kitHome, asked, entry, host.launcherHash);
  return kept.kind === 'intact' ? kept : { kind: 'broken', why: `${check.why}, and kept ${asked}: ${kept.why}` };
}

/**
 * The exit that blocks the call: 0 once the host's own reply is written, else 2. `reason` is what the reply says.
 * With no reply for the host and event, or a write that fails, the exit is all there is. A second reply would spoil
 * what the entry wrote, so none is added: its own whole refusal stands on exit 0, as a shell may change a 2 into an exit
 * the host does not block on, and any other output ends 2.
 */
function blockExit(host: LauncherProcess, words: LauncherWords, reason: string): 0 | 2 {
  const template = blockTemplate(host.blockReplies, words.rest, words.event);
  if (template === undefined) return 2;
  const output = host.output();
  if (output !== '') return output !== undefined && isWholeBlock(template, output) ? 0 : 2;
  try {
    host.writeReply(`${withReason(template, reason)}\n`);
    return 0;
  } catch {
    return 2;
  }
}

/** One run: check the install, then run its entry; a failure or a crash ends with the event's failure exit. */
export async function launch(host: LauncherProcess): Promise<void> {
  const words = readWords(host.argv);
  const fail = (why: string, kept?: readonly string[]): void => {
    const exit = failureExit(words, why, kept);
    host.writeError(`${exit.note}\n`);
    host.exit(exit.code === 2 ? blockExit(host, words, exit.note) : exit.code);
  };
  if (words.entry === undefined) return fail('the hook line names an entry script teamrig does not have');
  const check = await runnable(host, words, words.entry);
  if (check.kind === 'broken') return fail(check.why, await keptVersions(host.files, host.kitHome));
  if (words.rest[0] === 'hook') {
    host.onEnd((code) => {
      if (code === 2) return blockExit(host, words, 'teamrig: a hook refused this; its error output says why');
      if (isHookAnswer(code)) return code;
      const exit = failureExit(words, `teamrig ended with exit ${code}`);
      host.writeError(`${exit.note}\n`);
      return exit.code === 2 ? blockExit(host, words, exit.note) : exit.code;
    });
  }
  try {
    await host.run(check.entry, words.rest);
  } catch (error) {
    fail(`teamrig could not start: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The kit home this launcher sits in: `<kit home>/bin/teamrig.mjs`. */
function kitHomeOf(script: string): string {
  return dirname(dirname(script));
}

/**
 * The real process `script`, the launcher file Node runs, starts teamrig in: its words, its kit home, its hash, and
 * the process hooks a run ends through. Only wiring, kept apart from `launch` so a spec can check each part.
 */
export function processLauncher(script: string): LauncherProcess {
  const head = process.argv.slice(0, 2);
  let writtenSync = (): string | undefined => '';
  return {
    argv: process.argv.slice(2),
    kitHome: kitHomeOf(script),
    launcherHash: textHash(readFileSync(script, 'utf8')),
    files: nodeLauncherFiles,
    blockReplies: BLOCK_REPLIES,
    run: async (entry, words) => {
      process.argv = [...head.slice(0, 1), entry, ...words];
      await import(pathToFileURL(entry).href);
    },
    writeError: (text) => process.stderr.write(text),
    writeReply: (text) => {
      writeWhole(writeSync, STDOUT, text);
    },
    // What the stream took may still be on its way out when the process ends, so it never counts as a whole answer.
    output: () => (process.stdout.bytesWritten > 0 ? undefined : writtenSync()),
    onEnd: (fix) => {
      writtenSync = watchStdoutWrites(nodeFs, syncBuiltinESMExports);
      const crash = (error: unknown): void => {
        process.stderr.write(`teamrig: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
        process.exit();
      };
      process.on('uncaughtException', crash);
      process.on('unhandledRejection', crash);
      process.on('exit', (code) => {
        process.exitCode = fix(code);
      });
    },
    exit: (code) => process.exit(code),
  };
}

/**
 * True when Node runs `script` itself. Both sides are read as real paths: Node gives this module its real path but
 * keeps the script word as typed, and a kit home below a linked folder must still run, as a launcher that ran nothing
 * would let a guard event through.
 */
export function isRunBy(script: string, argv1: string | undefined): boolean {
  if (argv1 === undefined) return false;
  try {
    return realpathSync.native(argv1) === realpathSync.native(script);
  } catch {
    return false;
  }
}

const self = fileURLToPath(import.meta.url);
if (isRunBy(self, process.argv[1])) await launch(processLauncher(self));
