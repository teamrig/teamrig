import { isAbsolute, join } from 'node:path';
import type { Files } from '../core/files.ts';
import { isNonNegativeInteger, isRecord, isStringArray, stringField } from '../core/guards.ts';
import { samePath } from '../core/paths.ts';
import { MANIFEST } from '../permissions/trim.ts';
import { sourceOfStored, type SetupHost, type SetupLocations, type SkippedFolder } from './backup-places.ts';

/** The manifest format this teamrig writes: 3 names the AI CLI (`host`) and its own folder (`hostHome`, was `claudeDir`). */
export const BACKUP_FORMAT = 3;
/** The format that added `teamSkills` and the files kept under `files/team-skills/`, still read. */
const TEAM_SKILLS_FORMAT = 2;
/** The format before `teamSkills`, still read: a backup made of a setup with no team skills folder of its own. */
const NO_TEAM_SKILLS_FORMAT = 1;
/** Formats 1 and 2 named no AI CLI: teamrig made them of Claude Code's setup alone, in Claude Code's folder `claudeDir`. */
const BEFORE_HOST_FORMATS_HOST = 'claude-code';

/** The AI CLI a backup names, as this run reads its places, or why this run cannot (an id it does not ship, or one whose folders it does not know). */
export type SetupHostLookup = { readonly kind: 'known'; readonly host: SetupHost } | { readonly kind: 'unknown'; readonly why: string };

/** Finds the AI CLI a backup names by its id. */
export type SetupHostOf = (id: string) => SetupHostLookup;

/** One file a setup backup keeps: where it was, its copy's path in the backup folder, its size and its SHA-256. */
export interface BackupEntry {
  readonly source: string;
  readonly stored: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** A setup backup's `manifest.json`, written last, so a folder without one is a backup that did not finish. */
export interface BackupManifest extends SetupLocations {
  readonly format: typeof BACKUP_FORMAT;
  /** When the backup was made, as an ISO time. */
  readonly createdAt: string;
  readonly files: readonly BackupEntry[];
  readonly absent: readonly string[];
  readonly skipped: readonly SkippedFolder[];
}

/**
 * A manifest's text as read: `host` when it names an AI CLI whose places this run cannot read, with why; once read,
 * with that AI CLI as this run reads its places.
 */
export type ParsedManifest =
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'host'; readonly host: string; readonly why: string }
  | { readonly kind: 'read'; readonly manifest: BackupManifest; readonly host: SetupHost };

/** A manifest as the backup folder holds it. */
export type ManifestRead = { readonly kind: 'missing' } | ParsedManifest;

const SHA256 = /^[0-9a-f]{64}$/;

export function manifestText(manifest: BackupManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** Each item of a JSON array read by `item`; undefined when `value` is no array or any item does not read. */
function listOf<T>(value: unknown, item: (value: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: T[] = [];
  for (const each of value) {
    const read = item(each);
    if (read === undefined) {
      return undefined;
    }
    items.push(read);
  }
  return items;
}

/** An entry whose `source` is where its `stored` path belongs for the setup at `at`; any other is refused. */
function entryOf(value: unknown, host: SetupHost, at: SetupLocations): BackupEntry | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const source = stringField(value, 'source');
  const stored = stringField(value, 'stored');
  const sha256 = stringField(value, 'sha256');
  const bytes = value['bytes'];
  const belongs = stored === undefined ? undefined : sourceOfStored(host, at, stored);
  if (source === undefined || stored === undefined || belongs === undefined || !samePath(source, belongs, host.platform)) {
    return undefined;
  }
  return sha256 !== undefined && SHA256.test(sha256) && isNonNegativeInteger(bytes) ? { source: belongs, stored, bytes, sha256 } : undefined;
}

function skippedOf(value: unknown): SkippedFolder | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const path = stringField(value, 'path');
  const why = stringField(value, 'why');
  return path === undefined || why === undefined ? undefined : { path, why };
}

/** A manifest's `teamSkills`: an absolute path, or absent, as format 1 always is. */
function teamSkillsReads(value: unknown, format: unknown): value is string | undefined {
  return value === undefined || (format !== NO_TEAM_SKILLS_FORMAT && typeof value === 'string' && isAbsolute(value));
}

/** The AI CLI a manifest names and its own folder: format 3's own fields, else Claude Code's in `claudeDir`. */
function hostFieldsOf(value: Readonly<Record<string, unknown>>): Pick<SetupLocations, 'host' | 'hostHome'> | undefined {
  const named = value['format'] === BACKUP_FORMAT;
  const host = named ? stringField(value, 'host') : BEFORE_HOST_FORMATS_HOST;
  const hostHome = stringField(value, named ? 'hostHome' : 'claudeDir');
  return host === undefined || host === '' || hostHome === undefined || !isAbsolute(hostHome) ? undefined : { host, hostHome };
}

const UNREADABLE = { kind: 'unreadable' } as const;

/**
 * The manifest in `text`, unreadable when it is not one this teamrig wrote (another format, a field missing or
 * edited). A format 1 or 2 manifest reads as the current format of Claude Code's setup, format 1 with no team skills
 * folder. Each entry is checked against the places of the AI CLI the manifest names, found by `hostOf`.
 */
export function parseManifest(text: string, hostOf: SetupHostOf): ParsedManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return UNREADABLE;
  }
  const format = isRecord(value) ? value['format'] : undefined;
  if (!isRecord(value) || (format !== BACKUP_FORMAT && format !== TEAM_SKILLS_FORMAT && format !== NO_TEAM_SKILLS_FORMAT)) {
    return UNREADABLE;
  }
  const createdAt = stringField(value, 'createdAt');
  const located = hostFieldsOf(value);
  const project = stringField(value, 'project');
  const teamSkills = value['teamSkills'];
  const absent = value['absent'];
  if (createdAt === undefined || located === undefined || project === undefined || !isAbsolute(project) || !isStringArray(absent)) {
    return UNREADABLE;
  }
  // setup scan tells a backup's age from when it was made.
  if (Number.isNaN(Date.parse(createdAt)) || !teamSkillsReads(teamSkills, value['format'])) {
    return UNREADABLE;
  }
  const lookup = hostOf(located.host);
  if (lookup.kind === 'unknown') {
    return { kind: 'host', host: located.host, why: lookup.why };
  }
  const at: SetupLocations = { ...located, project, teamSkills };
  const files = listOf(value['files'], (entry) => entryOf(entry, lookup.host, at));
  const skipped = listOf(value['skipped'], skippedOf);
  return files === undefined || skipped === undefined ? UNREADABLE : { kind: 'read', manifest: { format: BACKUP_FORMAT, createdAt, ...at, files, absent, skipped }, host: lookup.host };
}

/** The manifest of the setup backup in `dir`. */
export async function readManifest(files: Files, dir: string, hostOf: SetupHostOf): Promise<ManifestRead> {
  const text = await files.read(join(dir, MANIFEST));
  return text === undefined ? { kind: 'missing' } : parseManifest(text, hostOf);
}
