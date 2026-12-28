import { posix, win32 } from 'node:path';
import { sha256Of } from '../setup/backup.ts';
import { ABOVE_CONTEXT, ABOVE_RULES, bundleAbovePath, bundleFilePath, bundleHostFilePath } from './bundle-format.ts';
import type { BundleManifest } from './bundle-manifest.ts';
import { textOfBytes } from './file-text.ts';
import { isTokenName, resolveTokens, type FolderNamings } from './path-tokens.ts';

/**
 * The plan of a team import (T5476 design, section 2; T5950 slice I1): each bundled file checked against the
 * manifest, each team's new place in this home, each token's path on this machine, and every file's new text and
 * target. Pure: the caller lists and reads the bundle and writes nothing on a dry run; the writer copies what the
 * plan holds, only when it has no refusal.
 */

/** One entry the caller found under the bundle folder (the manifest aside), at its bundle path with forward slashes. */
export interface BundleEntry {
  readonly path: string;
  /** A link or junction is `link`; anything that is neither a regular file nor a link is `other`. */
  readonly kind: 'file' | 'link' | 'other';
  /** The file's bytes, or undefined when it could not be read. */
  readonly bytes: Uint8Array | undefined;
  /** Why the file could not be read (an OS error, past the limit), when the caller knows: the refusal names it. */
  readonly unread?: string;
}

export interface ImportInput {
  readonly manifest: BundleManifest;
  readonly entries: readonly BundleEntry[];
  /** The teams this home already holds. */
  readonly teamsHere: readonly string[];
  readonly kitHome: string;
  readonly userHome: string;
  readonly platform: NodeJS.Platform;
  /** Each AI CLI's folder naming here, which writes a folder-form token. */
  readonly namings: FolderNamings;
  /** The folder a team has, or will have, in this home. */
  readonly folderOf: (team: string) => string;
  /** The owner's `--layout` choices: a team's new parent, or undefined to make it a root. */
  readonly layout: ReadonlyMap<string, string | undefined>;
  /** The owner's `--map` choices: a token name and its path on this machine. */
  readonly map: ReadonlyMap<string, string>;
}

/** An imported team's new place: `madeRoot` when it had a parent in the bundle and is a root here. */
export interface PlannedTeam {
  readonly name: string;
  readonly parent: string | undefined;
  readonly bundleParent: string | undefined;
  readonly madeRoot: boolean;
  readonly folder: string;
}

/** A file the import writes: its new text, with every token resolved, at its target under the team's new folder. */
export interface PlannedImportFile {
  readonly team: string;
  readonly path: string;
  readonly target: string;
  /** The text with every token resolved, or undefined for a binary file, written as its bytes alone. */
  readonly text: string | undefined;
  /** The exact bytes the import writes. */
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly sha256: string;
}

/** Where a token's path on this machine came from. */
export type TokenSource = 'machine' | 'team' | 'map';

export interface TokenValue {
  readonly name: string;
  readonly path: string;
  readonly from: TokenSource;
}

/** Why the import stops: the bundle path, team, `--map` or `--layout` entry it is about, and the reason. */
export interface ImportRefusal {
  readonly subject: string;
  readonly reason: string;
}

/**
 * A team above an imported one that stayed behind (T5979): what its teams followed from it, with every token resolved.
 * The import reads it and writes no file of it; `rules` or `context` is undefined when the bundle holds none.
 */
export interface PlannedAboveTeam {
  readonly name: string;
  readonly parent: string | undefined;
  readonly rules: string | undefined;
  readonly context: string | undefined;
}

export interface ImportPlan {
  readonly teams: readonly PlannedTeam[];
  readonly files: readonly PlannedImportFile[];
  readonly above: readonly PlannedAboveTeam[];
  readonly tokens: readonly TokenValue[];
  readonly refusals: readonly ImportRefusal[];
  /** The id floor: no task this home numbers after the import may take an id at or below it. */
  readonly highestId: number;
}

type Refuse = (subject: string, reason: string) => void;

function pathRules(platform: NodeJS.Platform): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

/**
 * Every bundle entry is a regular file the manifest lists, a team's, an AI CLI's or a team above's; a link, junction
 * or unlisted file refuses the bundle.
 */
function checkEntries(input: ImportInput, refuse: Refuse): Map<string, BundleEntry> {
  const listed = new Set([
    ...input.manifest.files.map((file) => bundleFilePath(file.team, file.path)),
    ...input.manifest.hostFiles.map((file) => bundleHostFilePath(file.host, file.kind, file.project, file.path)),
    ...input.manifest.above.flatMap((team) => team.files.map((file) => bundleAbovePath(team.name, file.path))),
  ]);
  const entries = new Map<string, BundleEntry>();
  for (const entry of input.entries) {
    if (entry.kind === 'link') {
      refuse(entry.path, 'is a link or junction; a bundle holds only plain files');
    } else if (entry.kind === 'other') {
      refuse(entry.path, 'is neither a plain file nor a folder');
    } else if (!listed.has(entry.path)) {
      refuse(entry.path, 'is not in the manifest; the bundle was changed after its export');
    } else {
      entries.set(entry.path, entry);
    }
  }
  return entries;
}

/** Each team's new parent: the owner's `--layout`, else the bundle's when that parent came along, else a root. */
function planTeams(input: ImportInput, refuse: Refuse): PlannedTeam[] {
  const imported = new Set(input.manifest.teams.map((team) => team.name));
  const here = new Set(input.teamsHere);
  for (const name of input.layout.keys()) {
    if (!imported.has(name)) {
      refuse(`--layout ${name}`, 'names a team the bundle does not hold');
    }
  }
  const parents = new Map<string, string | undefined>();
  for (const team of input.manifest.teams) {
    if (here.has(team.name)) {
      refuse(`team ${team.name}`, 'already exists in this home; remove or rename it first');
    }
    const chosen = input.layout.has(team.name);
    const parent = chosen ? input.layout.get(team.name) : team.parent !== undefined && imported.has(team.parent) ? team.parent : undefined;
    if (chosen && parent !== undefined && !imported.has(parent) && !here.has(parent)) {
      refuse(`--layout ${team.name}`, `puts it under ${parent}, a team neither imported nor in this home`);
    }
    parents.set(team.name, parent);
  }
  for (const name of imported) {
    let at = parents.get(name);
    for (let steps = 0; at !== undefined && imported.has(at) && steps <= imported.size; steps += 1) {
      if (at === name) {
        refuse(`team ${name}`, 'sits under itself in the new layout');
        break;
      }
      at = parents.get(at);
    }
  }
  return input.manifest.teams.map((team) => {
    const parent = parents.get(team.name);
    return { name: team.name, parent, bundleParent: team.parent, madeRoot: parent === undefined && team.parent !== undefined, folder: input.folderOf(team.name) };
  });
}

/** Each token's path here: `--map` first, else this machine's homes, else a team's folder; `project:*` only by map. */
function planTokens(input: ImportInput, refuse: Refuse): TokenValue[] {
  const rules = pathRules(input.platform);
  const carried = new Set(input.manifest.tokens);
  const values = new Map<string, TokenValue>();
  for (const [name, path] of input.map) {
    if (!isTokenName(name)) {
      refuse(`--map ${name}`, 'is no token name (kitHome, userHome, project:<name> or team:<name>)');
    } else if (!carried.has(name)) {
      refuse(`--map ${name}`, 'names a token the bundle does not carry');
    } else if (!rules.isAbsolute(path)) {
      refuse(`--map ${name}`, `maps to ${path}, which is no absolute path on this machine`);
    } else {
      values.set(name, { name, path, from: 'map' });
    }
  }
  const teams = new Set([...input.manifest.teams.map((team) => team.name), ...input.teamsHere]);
  for (const name of carried) {
    if (values.has(name)) {
      continue;
    }
    if (name === 'kitHome' || name === 'userHome') {
      values.set(name, { name, path: name === 'kitHome' ? input.kitHome : input.userHome, from: 'machine' });
    } else if (name.startsWith('team:') && teams.has(name.slice('team:'.length))) {
      values.set(name, { name, path: input.folderOf(name.slice('team:'.length)), from: 'team' });
    }
  }
  return [...values.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** A bundled file as the import writes it: a text file's tokens resolved, with its new bytes, size and sha256. */
export interface ResolvedFile {
  /** The text with every token resolved, or undefined for a binary file, written as its bytes alone. */
  readonly text: string | undefined;
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly sha256: string;
  /** The tokens the text names that have no path on this machine. */
  readonly unmapped: readonly string[];
  /** The AI CLIs whose folder names the text holds as tokens that have no folder naming here. */
  readonly unnamed: readonly string[];
}

/** A text file's resolved form: an AI CLI's file is always one, never carried as bytes alone. */
export interface ResolvedText extends ResolvedFile {
  readonly text: string;
}

/**
 * The bundled file at bundle path `at`, checked against the size and sha256 the manifest records: a binary one as
 * its bytes, a text one with its tokens resolved; or why it cannot be imported: missing, unreadable, changed since
 * the export, or no text where the manifest carries text.
 */
export function resolvedEntry(
  entries: ReadonlyMap<string, BundleEntry>,
  at: string,
  recorded: { readonly size: number; readonly sha256: string; readonly binary?: boolean },
  paths: ReadonlyMap<string, string>,
  platform: NodeJS.Platform,
  namings: FolderNamings,
): ResolvedFile | { readonly problem: string } {
  if (recorded.binary !== true) {
    return resolvedTextEntry(entries, at, recorded, paths, platform, namings);
  }
  const bytes = recordedBytes(entries, at, recorded);
  return 'problem' in bytes ? bytes : { text: undefined, bytes: bytes.bytes, size: recorded.size, sha256: recorded.sha256, unmapped: [], unnamed: [] };
}

/** A bundle entry the manifest carries as text, with its tokens resolved; a file that is no UTF-8 text is a problem. */
export function resolvedTextEntry(
  entries: ReadonlyMap<string, BundleEntry>,
  at: string,
  recorded: { readonly size: number; readonly sha256: string },
  paths: ReadonlyMap<string, string>,
  platform: NodeJS.Platform,
  namings: FolderNamings,
): ResolvedText | { readonly problem: string } {
  const read = recordedBytes(entries, at, recorded);
  if ('problem' in read) {
    return read;
  }
  const text = textOfBytes(read.bytes);
  if (text === undefined) {
    return { problem: 'is no UTF-8 text, but the manifest carries it as text' };
  }
  const resolved = resolveTokens(text, paths, platform, namings);
  const out = Uint8Array.from(Buffer.from(resolved.text, 'utf8'));
  return { text: resolved.text, bytes: out, size: out.length, sha256: sha256Of(out), unmapped: resolved.unmapped, unnamed: resolved.unnamed };
}

/** A bundle entry's bytes, once they match the size and sha256 its manifest line records. */
function recordedBytes(
  entries: ReadonlyMap<string, BundleEntry>,
  at: string,
  recorded: { readonly size: number; readonly sha256: string },
): { readonly bytes: Uint8Array } | { readonly problem: string } {
  const entry = entries.get(at);
  if (entry === undefined) {
    return { problem: 'is in the manifest but not in the bundle folder' };
  }
  if (entry.bytes === undefined) {
    return { problem: entry.unread === undefined ? 'could not be read' : `could not be read (${entry.unread})` };
  }
  if (entry.bytes.length !== recorded.size || sha256Of(entry.bytes) !== recorded.sha256) {
    return { problem: 'differs from the size or sha256 the manifest records; the bundle was changed after its export' };
  }
  return { bytes: entry.bytes };
}

/**
 * The refusals of what a resolved file left as written, naming the file: a token with no path on this machine, and a
 * folder-form token of an AI CLI that names no folder here.
 */
function leftRefusals(resolved: Pick<ResolvedFile, 'unmapped' | 'unnamed'>, at: string): ImportRefusal[] {
  return [
    ...resolved.unmapped.map((name) => ({ subject: `token ${name}`, reason: `has no path on this machine (first in ${at}); give one with --map ${name}=<path>` })),
    ...resolved.unnamed.map((host) => ({
      subject: `folder names of ${host}`,
      reason: `are tokens this teamrig cannot write: ${host} names no folder here (first in ${at}); update teamrig`,
    })),
  ];
}

/** Keeps each refusal of what files left as written once, at the first file that left it. */
export class LeftAsWritten {
  readonly #first = new Map<string, ImportRefusal>();

  add(resolved: Pick<ResolvedFile, 'unmapped' | 'unnamed'>, at: string): void {
    for (const refusal of leftRefusals(resolved, at).filter((refusal) => !this.#first.has(refusal.subject))) {
      this.#first.set(refusal.subject, refusal);
    }
  }

  refusals(): ImportRefusal[] {
    return [...this.#first.values()];
  }
}

function planFiles(
  input: ImportInput,
  entries: ReadonlyMap<string, BundleEntry>,
  paths: ReadonlyMap<string, string>,
  left: LeftAsWritten,
  refuse: Refuse,
): PlannedImportFile[] {
  const rules = pathRules(input.platform);
  const files: PlannedImportFile[] = [];
  for (const file of input.manifest.files) {
    const at = bundleFilePath(file.team, file.path);
    const resolved = resolvedEntry(entries, at, file, paths, input.platform, input.namings);
    if ('problem' in resolved) {
      refuse(at, resolved.problem);
      continue;
    }
    left.add(resolved, at);
    const target = rules.join(input.folderOf(file.team), ...file.path.split('/'));
    files.push({ team: file.team, path: file.path, target, text: resolved.text, bytes: resolved.bytes, size: resolved.size, sha256: resolved.sha256 });
  }
  return files;
}

/** Each team above that stayed behind, its files checked and resolved as a team's are. */
function planAbove(
  input: ImportInput,
  entries: ReadonlyMap<string, BundleEntry>,
  paths: ReadonlyMap<string, string>,
  left: LeftAsWritten,
  refuse: Refuse,
): PlannedAboveTeam[] {
  return input.manifest.above.map((team) => {
    const texts = new Map<string, string>();
    for (const file of team.files) {
      const at = bundleAbovePath(team.name, file.path);
      const resolved = resolvedTextEntry(entries, at, file, paths, input.platform, input.namings);
      if ('problem' in resolved) {
        refuse(at, resolved.problem);
        continue;
      }
      left.add(resolved, at);
      texts.set(file.path, resolved.text);
    }
    return { name: team.name, parent: team.parent, rules: texts.get(ABOVE_RULES), context: texts.get(ABOVE_CONTEXT) };
  });
}

/** The import's plan: refusals first, so a dry run lists everything that stops it at once. */
export function planImport(input: ImportInput): ImportPlan {
  const refusals: ImportRefusal[] = [];
  const refuse: Refuse = (subject, reason) => {
    refusals.push({ subject, reason });
  };
  const entries = checkEntries(input, refuse);
  const teams = planTeams(input, refuse);
  const tokens = planTokens(input, refuse);
  const paths = new Map(tokens.map((token) => [token.name, token.path]));
  const left = new LeftAsWritten();
  const files = planFiles(input, entries, paths, left, refuse);
  const above = planAbove(input, entries, paths, left, refuse);
  for (const refusal of left.refusals()) {
    refuse(refusal.subject, refusal.reason);
  }
  return { teams, files, above, tokens, refusals, highestId: input.manifest.highestId };
}
