import { isRecord } from '../core/guards.ts';
import { parseObject, toJsonlLine, VERSION_FIELD } from '../core/jsonl.ts';

/** The format of the stored cache; a file of another one is read as empty and written over. */
export const COMMITTED_CACHE_FORMAT = 1;

/** The key of one worktree head's committed paths: the commit and the base branch they were read against. */
function keyOf(base: string, head: string): string {
  return `${head} ${base}`;
}

function isPathList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((path) => typeof path === 'string');
}

/**
 * The paths each worktree head commits since it left its base branch, by head commit and base (T3190). What a commit
 * changes since its merge base never changes while the base gains commits the branch does not hold, so a start or a
 * check reads only the heads that moved, not every worktree of the team. A branch merged into its base by a merge commit
 * keeps its old paths until its head moves; its task is done by then, and done work is not read.
 */
export class CommittedPathsCache {
  private changedSinceRead = false;
  private readonly entries: Map<string, readonly string[]>;

  private constructor(entries: Map<string, readonly string[]>) {
    this.entries = entries;
  }

  /** The cache stored as `text`; empty when there is none, or it is not one this format reads. */
  static parse(text: string | undefined): CommittedPathsCache {
    const record = text === undefined ? undefined : parseObject(text.trim());
    const stored = record?.['heads'];
    if (record?.[VERSION_FIELD] !== COMMITTED_CACHE_FORMAT || !isRecord(stored)) {
      return new CommittedPathsCache(new Map());
    }
    const entries = new Map<string, readonly string[]>();
    for (const [key, paths] of Object.entries(stored)) {
      if (isPathList(paths)) {
        entries.set(key, paths);
      }
    }
    return new CommittedPathsCache(entries);
  }

  /** Whether `set` or `keepOnly` changed it since it was read, so it needs writing back. */
  get changed(): boolean {
    return this.changedSinceRead;
  }

  get(base: string, head: string): readonly string[] | undefined {
    return this.entries.get(keyOf(base, head));
  }

  set(base: string, head: string, paths: readonly string[]): void {
    this.entries.set(keyOf(base, head), paths);
    this.changedSinceRead = true;
  }

  /** Drops every head not in `heads` (each a `{ base, head }` some worktree still has checked out), so the file holds only live heads. */
  keepOnly(heads: readonly { readonly base: string; readonly head: string }[]): void {
    const live = new Set(heads.map(({ base, head }) => keyOf(base, head)));
    for (const key of [...this.entries.keys()]) {
      if (!live.has(key)) {
        this.entries.delete(key);
        this.changedSinceRead = true;
      }
    }
  }

  /** The text to store. */
  format(): string {
    return toJsonlLine({ [VERSION_FIELD]: COMMITTED_CACHE_FORMAT, heads: Object.fromEntries(this.entries) });
  }
}
