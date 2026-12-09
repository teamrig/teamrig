import type { Surface } from './plugin-api-surface.ts';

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

/** At most this many changes are listed; the count names the rest. */
const LISTED = 20;

/** The lines a verdict prints, none for `same`. */
export function verdictLines(verdict: Verdict, snapshot: Snapshot, version: string): string[] {
  if (verdict.kind === 'same') {
    return [];
  }
  const listed = verdict.changes.slice(0, LISTED).map((change) => `  ${change.breaks ? 'breaks' : 'keeps'} ${change.kind} ${change.key}`);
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
