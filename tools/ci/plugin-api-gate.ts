import type { Surface } from './plugin-api-surface.ts';

/**
 * The plugin API gate (T6419): the exported surface may change only with `API_VERSION`, by at least the bump the
 * change needs. The snapshot (`tools/ci/plugin-api-surface.json`) records the surface with the version it shipped
 * under; the gate compares the live surface with it.
 */

/** How far a version moved, or must move, least first. */
export const BUMPS = ['none', 'patch', 'minor', 'major'] as const;
export type Bump = (typeof BUMPS)[number];

export type ChangeKind = 'removed' | 'added' | 'now-required' | 'now-optional' | 'changed';

export interface SurfaceChange {
  readonly key: string;
  readonly kind: ChangeKind;
  readonly bump: 'minor' | 'major';
}

export interface Snapshot {
  readonly apiVersion: string;
  readonly surface: Surface;
}

export type Verdict =
  | { readonly kind: 'same' }
  /** The surface or version moved by enough: only the snapshot is behind, which `--write` records. */
  | { readonly kind: 'unrecorded'; readonly changes: readonly SurfaceChange[] }
  /** The surface moved past what the version's move allows: `API_VERSION` must rise by `needed` first. */
  | { readonly kind: 'short'; readonly needed: 'minor' | 'major'; readonly moved: Bump; readonly changes: readonly SurfaceChange[] };

/** The type a member key belongs to (`Tracker` of `Tracker.open`), or undefined for an export or a type itself. */
function ownerOf(key: string): string | undefined {
  const dot = key.indexOf('.');
  if (dot >= 0) {
    return key.slice(0, dot);
  }
  const call = key.indexOf('(');
  return call >= 0 ? key.slice(0, call) : undefined;
}

/**
 * Each entry that differs between `before` and `after`, with the bump it needs: a removed (or renamed) entry and a
 * member made required, or added required to a type that was already there, break an adapter (major); an added
 * optional member, a new export or type, a member made optional and a changed type are minor, the last two left to
 * the reviewer to raise when they break an adapter that reads them.
 */
export function surfaceChanges(before: Surface, after: Surface): SurfaceChange[] {
  const changes: SurfaceChange[] = [];
  for (const [key, was] of Object.entries(before)) {
    const now = after[key];
    if (now === undefined) {
      changes.push({ key, kind: 'removed', bump: 'major' });
    } else if (was.optional && !now.optional) {
      changes.push({ key, kind: 'now-required', bump: 'major' });
    } else if (!was.optional && now.optional) {
      changes.push({ key, kind: 'now-optional', bump: 'minor' });
    } else if (was.text !== now.text) {
      changes.push({ key, kind: 'changed', bump: 'minor' });
    }
  }
  for (const [key, now] of Object.entries(after)) {
    if (before[key] !== undefined) {
      continue;
    }
    const owner = ownerOf(key);
    const toOldType = owner !== undefined && before[owner] !== undefined;
    changes.push({ key, kind: 'added', bump: toOldType && !now.optional ? 'major' : 'minor' });
  }
  return changes.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** How far `to` moved from `from`; a version that went back, or is no plain semver, counts as no move. */
export function bumpBetween(from: string, to: string): Bump {
  const a = SEMVER.exec(from);
  const b = SEMVER.exec(to);
  if (a === null || b === null) {
    return 'none';
  }
  const [major, minor, patch] = [1, 2, 3].map((index) => Number(b[index]) - Number(a[index]));
  if (major === undefined || minor === undefined || patch === undefined || major < 0) {
    return 'none';
  }
  if (major > 0) {
    return 'major';
  }
  if (minor !== 0) {
    return minor > 0 ? 'minor' : 'none';
  }
  return patch > 0 ? 'patch' : 'none';
}

function rank(bump: Bump): number {
  return BUMPS.indexOf(bump);
}

/** The gate's verdict on the live surface under `version` against the recorded snapshot. */
export function gateVerdict(snapshot: Snapshot, surface: Surface, version: string): Verdict {
  const changes = surfaceChanges(snapshot.surface, surface);
  const moved = bumpBetween(snapshot.apiVersion, version);
  if (changes.length === 0) {
    return version === snapshot.apiVersion ? { kind: 'same' } : { kind: 'unrecorded', changes };
  }
  const needed = changes.some((change) => change.bump === 'major') ? 'major' : 'minor';
  return rank(moved) >= rank(needed) ? { kind: 'unrecorded', changes } : { kind: 'short', needed, moved, changes };
}

/** At most this many changes are listed; the count names the rest. */
const LISTED = 20;

/** The lines a verdict prints, none for `same`. */
export function verdictLines(verdict: Verdict, snapshot: Snapshot, version: string): string[] {
  if (verdict.kind === 'same') {
    return [];
  }
  const listed = verdict.changes.slice(0, LISTED).map((change) => `  ${change.bump} ${change.kind} ${change.key}`);
  const rest = verdict.changes.length > LISTED ? [`  and ${verdict.changes.length - LISTED} more`] : [];
  if (verdict.kind === 'short') {
    return [
      `plugin API: ${verdict.changes.length} change(s) to the exported surface need a ${verdict.needed} rise of API_VERSION (src/plugin-api/version.ts), which moved ${verdict.moved === 'none' ? 'not at all' : `only ${verdict.moved}`} from ${snapshot.apiVersion} to ${version}:`,
      ...listed,
      ...rest,
      `raise it, say why in its comment, then run: node tools/ci/plugin-api-surface-cli.ts --write`,
    ];
  }
  return [
    `plugin API: the snapshot (tools/ci/plugin-api-surface.json, ${snapshot.apiVersion}) is behind the surface at ${version}${verdict.changes.length === 0 ? '' : `, ${verdict.changes.length} change(s)`}:`,
    ...listed,
    ...rest,
    `record it: node tools/ci/plugin-api-surface-cli.ts --write`,
  ];
}
