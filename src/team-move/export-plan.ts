import * as nodePath from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { sha256Of } from '../setup/backup.ts';
import { bundleStamp } from './bundle-format.ts';
import { sideOf, type InventoryEntry, type PathRules } from './inventory.ts';
import { absolutePathsIn, tokenizeText, tokensIn, type PathRoot } from './path-tokens.ts';

/**
 * The plan of a team export (T5476 design, T5950 slice E2): which of each team's files go in the bundle, each one's
 * text with its machine paths tokenized, and the manifest. Pure: the caller lists and reads the files and writes
 * nothing on a dry run; the writer (slice E3) copies what the plan holds, only when it has no refusal.
 */

/**
 * One file under a team's folder, as the caller read it: its `text` (undefined when it could not be read), or the
 * `bytes` of a file that is no UTF-8 text (an image, an archive), carried byte for byte.
 */
export type ExportFile =
  | { readonly path: string; readonly text: string | undefined }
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

export interface ExportInput {
  readonly teams: readonly ExportTeam[];
  readonly roots: readonly PathRoot[];
  readonly platform: NodeJS.Platform;
  /** Private files (the secret incident log) go in only when the owner asks. */
  readonly includePrivate: boolean;
  /**
   * Files and folders the owner named to leave out, each file at or under one: checked before anything else, so a
   * skipped file never refuses the export, whether unreadable, secret-shaped or holding a token.
   */
  readonly skip: readonly string[];
  readonly scanner: Pick<SecretScanner, 'find'>;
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

/** Why a file stops the export; the reason names a secret's shape, never its text. */
export interface ExportRefusal {
  readonly team: string;
  readonly path: string;
  readonly reason: string;
}

/** An absolute path no root covered, carried as written in a planned file and listed for the owner. */
export interface LoosePath {
  readonly team: string;
  readonly file: string;
  readonly path: string;
  readonly line: number;
}

/** A file left out because the owner named it, or a folder above it, in `--skip`. */
export interface SkippedFile {
  readonly team: string;
  readonly path: string;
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
  readonly refusals: readonly ExportRefusal[];
  readonly loosePaths: readonly LoosePath[];
  readonly skipped: readonly SkippedFile[];
  /** Each `skip` entry no file of any team is at or under, as named: a mistyped path leaves out nothing it meant to. */
  readonly unusedSkips: readonly string[];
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
function secretLine(text: string, scanner: Pick<SecretScanner, 'find'>): number | undefined {
  const index = text.split('\n').findIndex((line) => scanner.find(line) !== undefined);
  return index === -1 ? undefined : index + 1;
}

interface TeamResult {
  readonly files: PlannedFile[];
  readonly refusals: ExportRefusal[];
  readonly loosePaths: LoosePath[];
  readonly skipped: SkippedFile[];
  readonly usedSkips: Set<string>;
  readonly leftOut: LeftOut;
}

/**
 * A binary file goes in byte for byte: no path is tokenized in it (rewriting bytes would break the file), but a
 * secret written in it as plain ASCII still stops the export. latin1 maps each byte to one character, so the scan
 * sees every byte and no decoding error hides one.
 */
function planBinary(team: string, path: string, bytes: Uint8Array, scanner: Pick<SecretScanner, 'find'>, result: TeamResult): void {
  const secret = scanner.find(Buffer.from(bytes).toString('latin1'));
  if (secret !== undefined) {
    result.refusals.push({ team, path, reason: `looks like it holds a secret (${secret.description}); move the secret out of it or name it in --skip, then export again` });
    return;
  }
  result.files.push({ team, path, text: undefined, bytes, size: bytes.length, sha256: sha256Of(bytes), tokens: new Map() });
}

function planTeam(team: ExportTeam, input: ExportInput, rules: PathRules): TeamResult {
  const result: TeamResult = { files: [], refusals: [], loosePaths: [], skipped: [], usedSkips: new Set(), leftOut: { machine: 0, private: 0, unknown: 0, skipped: 0 } };
  const refuse = (path: string, reason: string): void => {
    result.refusals.push({ team: team.name, path, reason });
  };
  for (const file of team.files) {
    const path = bundlePath(team.folder, file.path, rules);
    if (path === undefined) {
      refuse(file.path, `is outside team ${team.name}'s folder`);
      continue;
    }
    const named = input.skip.filter((skip) => atOrUnder(skip, file.path, rules));
    if (named.length > 0) {
      named.forEach((skip) => result.usedSkips.add(skip));
      result.skipped.push({ team: team.name, path });
      result.leftOut.skipped += 1;
      continue;
    }
    const side = sideOf(team.inventory, file.path, rules);
    if (side === 'machine' || side === 'unknown' || (side === 'private' && !input.includePrivate)) {
      result.leftOut[side] += 1;
      continue;
    }
    if ('bytes' in file) {
      planBinary(team.name, path, file.bytes, input.scanner, result);
      continue;
    }
    if (file.text === undefined) {
      refuse(path, 'could not be read; name it in --skip to leave it out, or fix it and export again');
      continue;
    }
    const held = tokensIn(file.text);
    if (held.length > 0) {
      refuse(path, `already holds a teamrig path token on line ${held.map((token) => token.line).join(', ')}; an import would rewrite it, so name it in --skip or edit it`);
      continue;
    }
    const { text, replaced } = tokenizeText(file.text, input.roots, input.platform);
    const secret = input.scanner.find(text);
    if (secret !== undefined) {
      const line = secretLine(text, input.scanner);
      const where = line === undefined ? '' : ` on line ${line}`;
      refuse(path, `looks like it holds a secret (${secret.description})${where}; move the secret out of it or name it in --skip, then export again`);
      continue;
    }
    const bytes = Uint8Array.from(Buffer.from(text, 'utf8'));
    result.files.push({ team: team.name, path, text, bytes, size: bytes.length, sha256: sha256Of(bytes), tokens: replaced });
    for (const loose of absolutePathsIn(text)) {
      result.loosePaths.push({ team: team.name, file: path, path: loose.path, line: loose.line });
    }
  }
  return result;
}

function byTeamAndPath(a: { readonly team: string; readonly path: string }, b: { readonly team: string; readonly path: string }): number {
  return a.team === b.team ? (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : a.team < b.team ? -1 : 1;
}

/** Each team's files planned in path order, with the manifest an import reads first. */
export function planExport(input: ExportInput): ExportPlan {
  const rules = input.rules ?? nodePath;
  const results = input.teams.map((team) => ({ team, result: planTeam(team, input, rules) }));
  const files = results.flatMap(({ result }) => result.files).sort(byTeamAndPath);
  const refusals = results.flatMap(({ result }) => result.refusals).sort(byTeamAndPath);
  const loosePaths = results.flatMap(({ result }) => result.loosePaths);
  const skipped = results.flatMap(({ result }) => result.skipped).sort(byTeamAndPath);
  const unusedSkips = input.skip.filter((skip) => !results.some(({ result }) => result.usedSkips.has(skip)));
  const leftOut = new Map(results.map(({ team, result }) => [team.name, result.leftOut]));
  const tokens = [...new Set(files.flatMap((file) => [...file.tokens.keys()]))].sort();
  const manifest: JsonRecord = {
    ...bundleStamp(input.writer),
    teams: input.teams.map((team) => (team.parent === undefined ? { name: team.name } : { name: team.name, parent: team.parent })),
    highestId: input.highestId,
    tokens,
    // `binary` only where true, so a text-only bundle's entries read as format 1's did.
    files: files.map((file) => ({ team: file.team, path: file.path, size: file.size, sha256: file.sha256, ...(file.text === undefined ? { binary: true } : {}) })),
    leftOut: Object.fromEntries([...leftOut].map(([name, counts]) => [name, { ...counts }])),
  };
  return { files, refusals, loosePaths, skipped, unusedSkips, leftOut, manifest };
}
