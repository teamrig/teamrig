import * as nodePath from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import type { SecretShapeHit } from '../core/secret-shapes.ts';
import type { SecretFinder } from '../secret-guard/redactor.ts';
import { sha256Of } from '../setup/backup.ts';
import type { HostMoveKind } from '../ports/host/move-files.ts';
import { ABOVE_CONTEXT, ABOVE_RULES, bundleAboveFolder, bundleHostFolder, bundleStamp, isProjectSegment } from './bundle-format.ts';
import { sideOf, type InventoryEntry, type PathRules } from './inventory.ts';
import { absolutePathsIn, tokenizeText, tokensIn, type FolderNamings, type PathRoot } from './path-tokens.ts';

/**
 * The plan of a team export (T5476 design, T5950 slice E2): which of each team's files go in the bundle, each one's
 * text with its machine paths tokenized, and the manifest. Pure: the caller lists and reads the files and writes
 * nothing on a dry run; the writer (slice E3) copies what the plan holds, only when it has no refusal.
 */

/**
 * One file under a team's folder, as the caller read it: its `text` (undefined when it could not be read, with
 * `unread` saying why: the OS error, a size past the bundle's limit), or the `bytes` of a file that is no UTF-8 text
 * (an image, an archive), carried byte for byte.
 */
export type ExportFile =
  | { readonly path: string; readonly text: string | undefined; readonly unread?: string }
  | { readonly path: string; readonly bytes: Uint8Array };

/** One team to export: its folder, the files listed under it, and the inventory that sides them. */
export interface ExportTeam {
  readonly name: string;
  /** The team above it in this home, written into the manifest's tree; undefined for a root team. */
  readonly parent: string | undefined;
  readonly folder: string;
  readonly inventory: readonly InventoryEntry[];
  readonly files: readonly ExportFile[];
}

/**
 * One of an AI CLI's own folders a team's move carries (T6608): the host's id, the kind of its files, the project
 * they belong to (undefined for the person's own), the folder, and the files the caller kept below it.
 */
export interface ExportHostFolder {
  readonly host: string;
  readonly kind: HostMoveKind;
  readonly project: string | undefined;
  readonly folder: string;
  readonly files: readonly ExportFile[];
}

/**
 * A team above an exported one that stays behind (T5979): what the exported team follows from it, so an import that
 * makes that team a root keeps it.
 */
export interface ExportAbove {
  readonly name: string;
  /** The team above it in this home; undefined for a root team, or when that team's config did not load. */
  readonly parent: string | undefined;
  /** Its rules file, or undefined when it has none. */
  readonly rules: ExportFile | undefined;
  /** Its config file as read: the file `--skip` and `--reviewed` name for `context`, which is drawn from it. */
  readonly config: ExportFile;
  /** Its kept rules and the account week keys as it reads them, the content of its `context.json`. */
  readonly context: JsonRecord;
}

export interface ExportInput {
  readonly teams: readonly ExportTeam[];
  /** The teams above that stay behind, each once; none when omitted. */
  readonly above?: readonly ExportAbove[];
  /** The AI CLIs' own folders the move carries; none when omitted. */
  readonly hostFolders?: readonly ExportHostFolder[];
  readonly roots: readonly PathRoot[];
  readonly platform: NodeJS.Platform;
  /** Each AI CLI's folder naming, so a file naming a root's folder in a host's home carries it as a token. */
  readonly namings: FolderNamings;
  /** Private files (the secret incident log) go in only when the owner asks. */
  readonly includePrivate: boolean;
  /**
   * Files and folders the owner named to leave out, each file at or under one: checked before anything else, so a
   * skipped file never refuses the export, whether unreadable, secret-shaped or holding a token.
   */
  readonly skip: readonly string[];
  /**
   * Files the owner read and found holding no secret though a shape matches (a note describing a secret's shape, an
   * archived event quoting a made-up one), each pinned to the sha256 of its bytes: such a file goes in as it is, and
   * one whose bytes changed since is refused again, so a secret written into it later still stops the export.
   */
  readonly reviewed: readonly ReviewedFile[];
  /**
   * What finds a secret in a file: the finders the secret guard judges a file or a tool's output by (the write-time
   * shapes and a secret variable's value), not the register's broad set, whose `password: x` shape flags prose by design
   * and so stopped an export on a doc comment or a note naming a variable (T6722).
   */
  readonly finders: readonly SecretFinder[];
  /** The highest task id the exported registers hold, so an import never numbers a task over one it brought. */
  readonly highestId: number;
  readonly writer?: string;
  readonly rules?: PathRules;
}

/** A file that goes in the bundle, at its path under the team's folder written with forward slashes. */
export interface PlannedFile {
  readonly team: string;
  readonly path: string;
  /** The tokenized text, or undefined for a binary file, which goes in as its bytes alone. */
  readonly text: string | undefined;
  /** The exact bytes the bundle holds: the tokenized text's UTF-8, or a binary file as read. */
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly sha256: string;
  readonly tokens: ReadonlyMap<string, number>;
}

/** One of an AI CLI's files that goes in the bundle, at its path below its folder written with forward slashes. */
export interface PlannedHostFile {
  readonly host: string;
  readonly kind: HostMoveKind;
  readonly project: string | undefined;
  readonly path: string;
  readonly text: string;
  /** The tokenized text's UTF-8, the exact bytes the bundle holds. */
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly sha256: string;
  readonly tokens: ReadonlyMap<string, number>;
}

/** A file of a team above that goes in the bundle: `rules.md` or `context.json`. */
export interface PlannedAboveFile {
  readonly path: string;
  readonly text: string;
  /** The tokenized text's UTF-8, the exact bytes the bundle holds. */
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly sha256: string;
  readonly tokens: ReadonlyMap<string, number>;
}

/** A team above that stays behind, with its files that go in; none of them when `--skip` left out both. */
export interface PlannedAbove {
  readonly name: string;
  readonly parent: string | undefined;
  readonly files: readonly PlannedAboveFile[];
}

/** What one of an AI CLI's folders gave the bundle: its place in it, the files in, and those `--skip` left out. */
export interface HostFolderCount {
  readonly place: string;
  readonly files: number;
  readonly skipped: number;
}

/**
 * Why a file stops the export; the reason names a secret's shape, never its text. `team` is the team's name, or for
 * an AI CLI's file its folder's place in the bundle (`hosts/<host>/<kind>/<project|->`, bundle-format.ts), or for a
 * team above that stays behind its own place there (`above/<team>`).
 */
export interface ExportRefusal {
  readonly team: string;
  readonly path: string;
  readonly reason: string;
}

/** An absolute path no root covered, carried as written in a planned file and listed for the owner; `team` as in a refusal. */
export interface LoosePath {
  readonly team: string;
  readonly file: string;
  readonly path: string;
  readonly line: number;
}

/** A file left out because the owner named it, or a folder above it, in `--skip`; `team` as in a refusal. */
export interface SkippedFile {
  readonly team: string;
  readonly path: string;
}

/**
 * A team's file no inventory entry names, so teamrig does not know whether the new machine needs it: left out, and
 * named so the lead can judge each before the move instead of re-deriving them from a count.
 */
export interface UnknownFile {
  readonly team: string;
  readonly path: string;
}

/** A file the owner reviewed (`--reviewed <file>@<sha256>`): its path as on this machine and the sha256 of its bytes. */
export interface ReviewedFile {
  readonly path: string;
  readonly sha256: string;
}

/** A file a secret shape matches that goes in because the owner reviewed it at these bytes; `team` as in a refusal. */
export interface CarriedReviewed {
  readonly team: string;
  readonly path: string;
  /** The shape that matched, named as a refusal would name it, never the text. */
  readonly description: string;
  readonly line: number | undefined;
  readonly sha256: string;
}

/** How many files each team left out, by why. */
export interface LeftOut {
  machine: number;
  private: number;
  unknown: number;
  skipped: number;
}

export interface ExportPlan {
  readonly files: readonly PlannedFile[];
  readonly hostFiles: readonly PlannedHostFile[];
  readonly hostFolders: readonly HostFolderCount[];
  readonly above: readonly PlannedAbove[];
  readonly refusals: readonly ExportRefusal[];
  readonly loosePaths: readonly LoosePath[];
  readonly skipped: readonly SkippedFile[];
  readonly unknown: readonly UnknownFile[];
  /** Each `skip` entry no file of any team is at or under, as named: a mistyped path leaves out nothing it meant to. */
  readonly unusedSkips: readonly string[];
  readonly reviewed: readonly CarriedReviewed[];
  /** Each `reviewed` path that names no file a secret shape matches: a mistyped or stale review carries nothing. */
  readonly unusedReviews: readonly string[];
  readonly leftOut: ReadonlyMap<string, LeftOut>;
  readonly manifest: JsonRecord;
}

function bundlePath(folder: string, file: string, rules: PathRules): string | undefined {
  const rel = rules.relative(folder, file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${rules.sep}`) || rules.isAbsolute(rel)) {
    return undefined;
  }
  return rel.split(rules.sep).join('/');
}

/** Whether `file` is `named` or a file under it. */
function atOrUnder(named: string, file: string, rules: PathRules): boolean {
  const rel = rules.relative(named, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${rules.sep}`) && !rules.isAbsolute(rel));
}

/**
 * The first line a secret shape matches on its own, so the owner knows where to look in a long file; undefined when
 * the match only spans lines, and then the refusal names the file alone.
 */
function secretLine(text: string, finders: readonly SecretFinder[]): number | undefined {
  const index = text.split('\n').findIndex((line) => firstSecret(line, finders) !== undefined);
  return index === -1 ? undefined : index + 1;
}

/** The first secret any of `finders` finds in `text`, finder by finder; undefined when none finds one. */
function firstSecret(text: string, finders: readonly SecretFinder[]): SecretShapeHit | undefined {
  for (const finder of finders) {
    const [hit] = finder.hitsIn(text);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** A file as it goes in: its tokenized text (undefined for a binary file), bytes, size, hash and loose paths. */
interface FileIn<Text extends string | undefined> {
  readonly kind: 'in';
  readonly text: Text;
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly sha256: string;
  readonly tokens: ReadonlyMap<string, number>;
  readonly loose: readonly { readonly path: string; readonly line: number }[];
}

interface FileRefused {
  readonly kind: 'refused';
  readonly reason: string;
}

/**
 * What the whole export shares across its teams and AI CLI folders: the `--skip` and `--reviewed` entries some file
 * used, so one naming only an AI CLI's file is not reported unused, and the reviewed files carried.
 */
interface Ledger {
  readonly usedSkips: Set<string>;
  readonly usedReviews: Set<string>;
  readonly reviewed: CarriedReviewed[];
}

/** Where a file sits: `team` as a refusal names it, the file as on this machine (as `--reviewed` names it), its bundle path. */
interface FilePlace {
  readonly team: string;
  readonly file: string;
  readonly path: string;
}

/** What a secret shape matched in a file, and the bytes a review of it pins. */
interface SecretHit {
  readonly original: Uint8Array;
  readonly description: string;
  readonly line: number | undefined;
}

/**
 * The refusal of a file a secret shape matches, or undefined when the owner reviewed it at exactly these bytes (T6652),
 * which carries it and records it in `ledger`. A refusal names the shape and line, never the text, and the sha256 a
 * review of these bytes would pin; a review of other bytes is refused naming both hashes.
 */
function secretRefusal(place: FilePlace, hit: SecretHit, input: ExportInput, rules: PathRules, ledger: Ledger): FileRefused | undefined {
  const sha256 = sha256Of(hit.original);
  const where = hit.line === undefined ? '' : ` on line ${hit.line}`;
  const review = input.reviewed.find((named) => rules.relative(named.path, place.file) === '');
  if (review !== undefined) {
    ledger.usedReviews.add(review.path);
  }
  if (review !== undefined && review.sha256 === sha256) {
    ledger.reviewed.push({ team: place.team, path: place.path, description: hit.description, line: hit.line, sha256 });
    return undefined;
  }
  const reason =
    review === undefined
      ? `looks like it holds a secret (${hit.description})${where}; move the secret out of it or name it in --skip, then export again; once you read it and it holds none, --reviewed ${place.file}@${sha256} carries it as it is`
      : `changed since it was reviewed: --reviewed pins sha256 ${review.sha256}, its bytes now hash to ${sha256}, and it looks like it holds a secret (${hit.description})${where}; read it again before you pin the new sha256`;
  return { kind: 'refused', reason };
}

/**
 * A binary file goes in byte for byte: no path is tokenized in it (rewriting bytes would break the file), but a
 * secret written in it as plain ASCII still stops the export unless the owner reviewed it. latin1 maps each byte to one
 * character, so the scan sees every byte and no decoding error hides one.
 */
function planBinary(bytes: Uint8Array, input: ExportInput, place: FilePlace, rules: PathRules, ledger: Ledger): FileIn<undefined> | FileRefused {
  const secret = firstSecret(Buffer.from(bytes).toString('latin1'), input.finders);
  const refused = secret === undefined ? undefined : secretRefusal(place, { original: bytes, description: secret.description, line: undefined }, input, rules, ledger);
  if (refused !== undefined) {
    return refused;
  }
  return { kind: 'in', text: undefined, bytes, size: bytes.length, sha256: sha256Of(bytes), tokens: new Map(), loose: [] };
}

/**
 * The steps every text file takes, a team's or an AI CLI's: read, no token already, tokenized, no secret unless
 * reviewed. `pinned` is the text of the file at `place.file` when `read` is only drawn from it, as a team above's
 * context is from its config: a review pins the bytes the owner can hash, which are that file's.
 */
function planText(
  read: string | undefined,
  input: ExportInput,
  unread: string | undefined,
  place: FilePlace,
  rules: PathRules,
  ledger: Ledger,
  pinned?: string,
): FileIn<string> | FileRefused {
  if (read === undefined) {
    const why = unread === undefined ? '' : ` (${unread})`;
    return { kind: 'refused', reason: `could not be read${why}; name it in --skip to leave it out, or fix it and export again` };
  }
  const held = tokensIn(read);
  if (held.length > 0) {
    return { kind: 'refused', reason: `already holds a teamrig path token on line ${held.map((token) => token.line).join(', ')}; an import would rewrite it, so name it in --skip or edit it` };
  }
  const { text, replaced } = tokenizeText(read, input.roots, input.platform, input.namings);
  const secret = firstSecret(text, input.finders);
  // The review pins the file as read, so the owner can hash it with any tool; the scan reads the tokenized text.
  const hit = secret === undefined ? undefined : { original: Uint8Array.from(Buffer.from(pinned ?? read, 'utf8')), description: secret.description, line: secretLine(text, input.finders) };
  const refused = hit === undefined ? undefined : secretRefusal(place, hit, input, rules, ledger);
  if (refused !== undefined) {
    return refused;
  }
  const bytes = Uint8Array.from(Buffer.from(text, 'utf8'));
  return { kind: 'in', text, bytes, size: bytes.length, sha256: sha256Of(bytes), tokens: replaced, loose: absolutePathsIn(text) };
}

/**
 * Whether the owner named `file`, or a folder above it, in `--skip`; each entry that names it is marked used in the
 * one set every team and AI CLI folder shares, so an entry naming only an AI CLI's file is not reported unused.
 */
function isSkipped(file: string, input: ExportInput, rules: PathRules, ledger: Ledger): boolean {
  const named = input.skip.filter((skip) => atOrUnder(skip, file, rules));
  named.forEach((skip) => ledger.usedSkips.add(skip));
  return named.length > 0;
}

interface TeamResult {
  readonly files: PlannedFile[];
  readonly refusals: ExportRefusal[];
  readonly loosePaths: LoosePath[];
  readonly skipped: SkippedFile[];
  readonly unknown: UnknownFile[];
  readonly leftOut: LeftOut;
}

function planTeam(team: ExportTeam, input: ExportInput, rules: PathRules, ledger: Ledger): TeamResult {
  const result: TeamResult = { files: [], refusals: [], loosePaths: [], skipped: [], unknown: [], leftOut: { machine: 0, private: 0, unknown: 0, skipped: 0 } };
  for (const file of team.files) {
    const path = bundlePath(team.folder, file.path, rules);
    if (path === undefined) {
      result.refusals.push({ team: team.name, path: file.path, reason: `is outside team ${team.name}'s folder` });
      continue;
    }
    if (isSkipped(file.path, input, rules, ledger)) {
      result.skipped.push({ team: team.name, path });
      result.leftOut.skipped += 1;
      continue;
    }
    const side = sideOf(team.inventory, file.path, rules);
    if (side === 'machine' || side === 'unknown' || (side === 'private' && !input.includePrivate)) {
      result.leftOut[side] += 1;
      if (side === 'unknown') {
        result.unknown.push({ team: team.name, path });
      }
      continue;
    }
    const place = { team: team.name, file: file.path, path };
    const planned = 'bytes' in file ? planBinary(file.bytes, input, place, rules, ledger) : planText(file.text, input, file.unread, place, rules, ledger);
    if (planned.kind === 'refused') {
      result.refusals.push({ team: team.name, path, reason: planned.reason });
      continue;
    }
    result.files.push({ team: team.name, path, text: planned.text, bytes: planned.bytes, size: planned.size, sha256: planned.sha256, tokens: planned.tokens });
    result.loosePaths.push(...planned.loose.map((loose) => ({ team: team.name, file: path, path: loose.path, line: loose.line })));
  }
  return result;
}

interface HostResult {
  readonly files: PlannedHostFile[];
  readonly count: HostFolderCount;
  readonly refusals: ExportRefusal[];
  readonly loosePaths: LoosePath[];
  readonly skipped: SkippedFile[];
}

function planHostFolder(folder: ExportHostFolder, input: ExportInput, rules: PathRules, ledger: Ledger): HostResult {
  const place = bundleHostFolder(folder.host, folder.kind, folder.project);
  const result: HostResult = { files: [], count: { place, files: 0, skipped: 0 }, refusals: [], loosePaths: [], skipped: [] };
  if (folder.project !== undefined && !isProjectSegment(folder.project)) {
    result.refusals.push({ team: place, path: folder.folder, reason: `project name ${folder.project} is no plain folder name; rename the repo in the team's config` });
    return result;
  }
  for (const file of folder.files) {
    const path = bundlePath(folder.folder, file.path, rules);
    if (path === undefined) {
      result.refusals.push({ team: place, path: file.path, reason: `is outside the ${folder.host} folder ${folder.folder}` });
      continue;
    }
    if (isSkipped(file.path, input, rules, ledger)) {
      result.skipped.push({ team: place, path });
      continue;
    }
    // An AI CLI reads its own files as text, and the import writes them back as text, so a binary one stays out.
    if ('bytes' in file) {
      result.refusals.push({ team: place, path, reason: "is no UTF-8 text, and an AI CLI's file goes in only as text; name it in --skip" });
      continue;
    }
    const planned = planText(file.text, input, file.unread, { team: place, file: file.path, path }, rules, ledger);
    if (planned.kind === 'refused') {
      result.refusals.push({ team: place, path, reason: planned.reason });
      continue;
    }
    const { host, kind, project } = folder;
    result.files.push({ host, kind, project, path, text: planned.text, bytes: planned.bytes, size: planned.size, sha256: planned.sha256, tokens: planned.tokens });
    result.loosePaths.push(...planned.loose.map((loose) => ({ team: place, file: path, path: loose.path, line: loose.line })));
  }
  return { ...result, count: { place, files: result.files.length, skipped: result.skipped.length } };
}

interface AboveResult {
  readonly above: PlannedAbove;
  readonly refusals: ExportRefusal[];
  readonly loosePaths: LoosePath[];
  readonly skipped: SkippedFile[];
}

/** The JSON a team above's `context.json` holds: two-space JSON and a closing newline. */
function contextText(context: JsonRecord): string {
  return `${JSON.stringify(context, null, 2)}\n`;
}

/**
 * The context of a team above that stays behind: its rules as they are and its `context.json`, each through the steps
 * a team's text file takes, so a secret or a token in one stops the export and `--skip` leaves that one file out.
 */
function planAbove(team: ExportAbove, input: ExportInput, rules: PathRules, ledger: Ledger): AboveResult {
  const place = bundleAboveFolder(team.name);
  const files: PlannedAboveFile[] = [];
  const result: AboveResult = { above: { name: team.name, parent: team.parent, files }, refusals: [], loosePaths: [], skipped: [] };
  const sources = [
    ...(team.rules === undefined ? [] : [{ path: ABOVE_RULES, file: team.rules, textOf: (read: string): string => read }]),
    { path: ABOVE_CONTEXT, file: team.config, textOf: (): string => contextText(team.context) },
  ];
  for (const { path, file, textOf } of sources) {
    if (isSkipped(file.path, input, rules, ledger)) {
      result.skipped.push({ team: place, path });
      continue;
    }
    if ('bytes' in file) {
      result.refusals.push({ team: place, path, reason: `comes from ${file.path}, which is no UTF-8 text; name that file in --skip` });
      continue;
    }
    const text = file.text === undefined ? undefined : textOf(file.text);
    const planned = planText(text, input, file.unread, { team: place, file: file.path, path }, rules, ledger, file.text);
    if (planned.kind === 'refused') {
      result.refusals.push({ team: place, path, reason: planned.reason });
      continue;
    }
    files.push({ path, text: planned.text, bytes: planned.bytes, size: planned.size, sha256: planned.sha256, tokens: planned.tokens });
    result.loosePaths.push(...planned.loose.map((loose) => ({ team: place, file: path, path: loose.path, line: loose.line })));
  }
  return result;
}

/**
 * Whether a file the caller walked below one of an AI CLI's folders goes in: every file when the folder names no
 * prefixes, else only one whose first name below the folder starts with one of them (`HostMoveFolder.namePrefixes`).
 */
export function isCarried(folder: string, file: string, namePrefixes: readonly string[] | undefined, rules: PathRules = nodePath): boolean {
  if (namePrefixes === undefined) {
    return true;
  }
  const first = bundlePath(folder, file, rules)?.split('/')[0];
  return first !== undefined && namePrefixes.some((prefix) => first.startsWith(prefix));
}

function byTeamAndPath(a: { readonly team: string; readonly path: string }, b: { readonly team: string; readonly path: string }): number {
  return a.team === b.team ? byText(a.path, b.path) : byText(a.team, b.team);
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hostPlace(file: PlannedHostFile): string {
  return `${bundleHostFolder(file.host, file.kind, file.project)}/${file.path}`;
}

/**
 * Each team's files, then the AI CLIs' files, planned in path order, then the context of the teams above that stay
 * behind, with the manifest an import reads first.
 */
export function planExport(input: ExportInput): ExportPlan {
  const rules = input.rules ?? nodePath;
  const ledger: Ledger = { usedSkips: new Set(), usedReviews: new Set(), reviewed: [] };
  const results = input.teams.map((team) => ({ team, result: planTeam(team, input, rules, ledger) }));
  const hosts = (input.hostFolders ?? []).map((folder) => planHostFolder(folder, input, rules, ledger));
  const aboves = (input.above ?? []).map((team) => planAbove(team, input, rules, ledger));
  const above = aboves.map((result) => result.above);
  const files = results.flatMap(({ result }) => result.files).sort(byTeamAndPath);
  const hostFiles = hosts.flatMap((host) => host.files).sort((a, b) => byText(hostPlace(a), hostPlace(b)));
  const parts = [...results.map(({ result }) => result), ...hosts, ...aboves];
  const refusals = parts.flatMap((part) => part.refusals).sort(byTeamAndPath);
  const loosePaths = parts.flatMap((part) => part.loosePaths);
  const skipped = parts.flatMap((part) => part.skipped).sort(byTeamAndPath);
  const unknown = results.flatMap(({ result }) => result.unknown).sort(byTeamAndPath);
  const unusedSkips = input.skip.filter((skip) => !ledger.usedSkips.has(skip));
  const reviewed = [...ledger.reviewed].sort(byTeamAndPath);
  const unusedReviews = input.reviewed.map(({ path }) => path).filter((path) => !ledger.usedReviews.has(path));
  const leftOut = new Map(results.map(({ team, result }) => [team.name, result.leftOut]));
  const tokens = [...new Set([...files, ...hostFiles, ...above.flatMap((team) => team.files)].flatMap((file) => [...file.tokens.keys()]))].sort();
  const manifest: JsonRecord = {
    ...bundleStamp(input.writer),
    teams: input.teams.map((team) => (team.parent === undefined ? { name: team.name } : { name: team.name, parent: team.parent })),
    highestId: input.highestId,
    tokens,
    // `binary` only where true, so a text-only bundle's entries read as format 1's did.
    files: files.map((file) => ({ team: file.team, path: file.path, size: file.size, sha256: file.sha256, ...(file.text === undefined ? { binary: true } : {}) })),
    hostFiles: hostFiles.map((file) => ({
      host: file.host,
      kind: file.kind,
      ...(file.project === undefined ? {} : { project: file.project }),
      path: file.path,
      size: file.size,
      sha256: file.sha256,
    })),
    above: above.map((team) => ({
      name: team.name,
      ...(team.parent === undefined ? {} : { parent: team.parent }),
      files: team.files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256 })),
    })),
    leftOut: Object.fromEntries([...leftOut].map(([name, counts]) => [name, { ...counts }])),
  };
  return { files, hostFiles, hostFolders: hosts.map((host) => host.count), above, refusals, loosePaths, skipped, unknown, unusedSkips, reviewed, unusedReviews, leftOut, manifest };
}
