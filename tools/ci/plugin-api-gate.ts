import { isRecord, recordField, stringField } from '../lib/guards.ts';
import type { Surface, SurfaceEntry } from './plugin-api-surface.ts';

/**
 * The plugin API gate (T6419): a change that breaks an adapter may land only with a major rise of `API_VERSION`, the
 * one part of it the loader reads (src/plugin-api/version.ts, T6541). The snapshot (`tools/ci/plugin-api-surface.json`)
 * records the surface with the version it shipped under; the gate compares the live surface with it, and fails too
 * while the snapshot is behind, so the next change is judged against what really shipped.
 */

export type ChangeKind = 'removed' | 'added' | 'now-required' | 'now-optional' | 'changed';

export interface SurfaceChange {
  readonly key: string;
  readonly kind: ChangeKind;
  /** Whether an adapter built against the old surface can break on it, which needs a major rise. */
  readonly breaks: boolean;
}

export interface Snapshot {
  readonly apiVersion: string;
  readonly surface: Surface;
}

export type Verdict =
  | { readonly kind: 'same' }
  /** The surface or version moved within what the version allows: only the snapshot is behind, which `--write` records. */
  | { readonly kind: 'unrecorded'; readonly changes: readonly SurfaceChange[] }
  /** A change breaks an adapter while the major stayed: `API_VERSION`'s major must rise first. */
  | { readonly kind: 'short'; readonly changes: readonly SurfaceChange[] };

/** The type a member key belongs to (`Tracker` of `Tracker.open` or `Tracker(0)`), or undefined for a type or export itself. */
function ownerOf(key: string): string | undefined {
  const dot = key.indexOf('.');
  if (dot >= 0) {
    return key.slice(0, dot);
  }
  const call = key.indexOf('(');
  return call >= 0 ? key.slice(0, call) : undefined;
}

const byKey = (a: SurfaceChange, b: SurfaceChange): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * Each entry that differs between `before` and `after`. A removed (or renamed) entry, a member made required, and a
 * required member added to a type that was already there break an adapter that implements or reads it. An added
 * optional member, a new export or type and a member made optional do not. A changed type is listed but left to the
 * reviewer: a widened return breaks a reader, a widened parameter does not, and the text alone cannot tell.
 */
export function surfaceChanges(before: Surface, after: Surface): SurfaceChange[] {
  const changes: SurfaceChange[] = [];
  for (const [key, was] of Object.entries(before)) {
    const now = after[key];
    if (now === undefined) {
      changes.push({ key, kind: 'removed', breaks: true });
    } else if (was.optional && !now.optional) {
      changes.push({ key, kind: 'now-required', breaks: true });
    } else if (!was.optional && now.optional) {
      changes.push({ key, kind: 'now-optional', breaks: false });
    } else if (was.text !== now.text) {
      changes.push({ key, kind: 'changed', breaks: false });
    }
  }
  for (const [key, now] of Object.entries(after)) {
    if (before[key] !== undefined) {
      continue;
    }
    const owner = ownerOf(key);
    const toOldType = owner !== undefined && before[owner] !== undefined;
    changes.push({ key, kind: 'added', breaks: toOldType && !now.optional });
  }
  return changes.sort(byKey);
}

const SEMVER = /^(\d+)\.\d+\.\d+$/;

/** Whether `to`'s major is above `from`'s; false when either is no plain semver. */
export function majorRose(from: string, to: string): boolean {
  const a = SEMVER.exec(from)?.[1];
  const b = SEMVER.exec(to)?.[1];
  return a !== undefined && b !== undefined && Number(b) > Number(a);
}

/** The gate's verdict on the live surface under `version` against the recorded snapshot. */
export function gateVerdict(snapshot: Snapshot, surface: Surface, version: string): Verdict {
  const changes = surfaceChanges(snapshot.surface, surface);
  if (changes.length === 0 && version === snapshot.apiVersion) {
    return { kind: 'same' };
  }
  const breaking = changes.some((change) => change.breaks);
  return breaking && !majorRose(snapshot.apiVersion, version) ? { kind: 'short', changes } : { kind: 'unrecorded', changes };
}

/** Why the snapshot file holds what it holds, written as its `$comment`. */
const SNAPSHOT_COMMENT =
  'The plugin API surface as it shipped (T6419): node tools/ci/plugin-api-surface-cli.ts fails a change that breaks an adapter without a major rise of API_VERSION, and --write records the surface.';

/** The `API_VERSION` the surface exports, from its entry's printed literal type (`"2.0.0"`); throws when it holds none. */
export function apiVersionOf(surface: Surface): string {
  const text = surface['API_VERSION']?.text;
  const version: unknown = text === undefined || !text.startsWith('"') ? undefined : JSON.parse(text);
  if (typeof version !== 'string' || !SEMVER.test(version)) {
    throw new Error(`the plugin API exports no API_VERSION literal like "2.0.0" (it prints ${text ?? 'nothing'})`);
  }
  return version;
}

function parseEntry(key: string, value: unknown): SurfaceEntry {
  const text = isRecord(value) ? stringField(value, 'text') : undefined;
  const optional = isRecord(value) ? value['optional'] : undefined;
  if (text === undefined || typeof optional !== 'boolean') {
    throw new Error(`the snapshot entry ${key} needs a text string and an optional boolean`);
  }
  return { optional, text };
}

/** A parsed snapshot file; throws on anything but `{ apiVersion: "<semver>", surface: { <key>: <entry> } }`. */
export function parseSnapshot(value: unknown): Snapshot {
  const apiVersion = isRecord(value) ? stringField(value, 'apiVersion') : undefined;
  const surface = isRecord(value) ? recordField(value, 'surface') : undefined;
  if (apiVersion === undefined || !SEMVER.test(apiVersion) || surface === undefined) {
    throw new Error('the snapshot needs an "apiVersion" like "2.0.0" and a "surface" object');
  }
  return { apiVersion, surface: Object.fromEntries(Object.entries(surface).map(([key, entry]) => [key, parseEntry(key, entry)])) };
}

/** The snapshot file's text, keys sorted, so each OS writes the same bytes. */
export function snapshotText(snapshot: Snapshot): string {
  const surface = Object.fromEntries(Object.entries(snapshot.surface).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${JSON.stringify({ $comment: SNAPSHOT_COMMENT, apiVersion: snapshot.apiVersion, surface }, null, 2)}\n`;
}

/** At most this many changes are listed; the count names the rest. */
const LISTED = 20;

/**
 * The lines a verdict prints, none for `same`. The changes that break an adapter come first, each group in key order,
 * so the cut at LISTED never hides the change a reader must answer.
 */
export function verdictLines(verdict: Verdict, snapshot: Snapshot, version: string): string[] {
  if (verdict.kind === 'same') {
    return [];
  }
  const ordered = [...verdict.changes.filter((change) => change.breaks), ...verdict.changes.filter((change) => !change.breaks)];
  const listed = ordered.slice(0, LISTED).map((change) => `  ${change.breaks ? 'breaks' : 'keeps'} ${change.kind} ${change.key}`);
  const rest = verdict.changes.length > LISTED ? [`  and ${verdict.changes.length - LISTED} more`] : [];
  if (verdict.kind === 'short') {
    const breaking = verdict.changes.filter((change) => change.breaks).length;
    return [
      `plugin API: ${breaking} change(s) to the exported surface break an adapter, and API_VERSION (src/plugin-api/version.ts) kept its major at ${version} from ${snapshot.apiVersion}:`,
      ...listed,
      ...rest,
      'raise its major and say what broke in its comment, or keep the old member beside the new; then run: node tools/ci/plugin-api-surface-cli.ts --write',
    ];
  }
  return [
    `plugin API: the snapshot (tools/ci/plugin-api-surface.json, ${snapshot.apiVersion}) is behind the surface at ${version}${verdict.changes.length === 0 ? '' : `, ${verdict.changes.length} change(s)`}:`,
    ...listed,
    ...rest,
    'record it: node tools/ci/plugin-api-surface-cli.ts --write',
  ];
}
