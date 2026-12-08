import type { FolderEntry } from '../core/folder-walk.ts';
import type { GuardFolders } from '../secret-guard/glob-files.ts';

export interface FakeGuardFoldersSeed {
  /** Absolute file paths, `/`-separated; every folder above one exists. */
  readonly files: readonly string[];
  /** Absolute paths that read as a link (a symlink or a junction) in their folder. */
  readonly links?: readonly string[];
  /** Absolute folder paths the guard cannot read. */
  readonly unreadable?: readonly string[];
}

/**
 * A `GuardFolders` over a fixed tree, recording each folder it is asked for, so a spec sees which folders a walk read.
 * A folder that is not in the tree (or is a file) lists nothing, as the disk's does.
 */
export class FakeGuardFolders implements GuardFolders {
  readonly read: string[] = [];
  private readonly tree = new Map<string, Map<string, FolderEntry['kind']>>();
  private readonly unreadable: ReadonlySet<string>;

  constructor(seed: FakeGuardFoldersSeed) {
    this.unreadable = new Set(seed.unreadable ?? []);
    for (const file of seed.files) {
      this.add(file, 'file');
    }
    for (const link of seed.links ?? []) {
      this.add(link, 'link');
    }
  }

  entries(dir: string): readonly FolderEntry[] | undefined {
    this.read.push(dir);
    if (this.unreadable.has(dir)) {
      return undefined;
    }
    const names = this.tree.get(dir);
    return names === undefined ? [] : [...names].sort(([a], [b]) => a.localeCompare(b)).map(([name, kind]) => ({ name, kind }));
  }

  private add(path: string, kind: FolderEntry['kind']): void {
    const cut = path.lastIndexOf('/');
    if (cut <= 0) {
      return;
    }
    const dir = path.slice(0, cut);
    const names = this.tree.get(dir) ?? new Map<string, FolderEntry['kind']>();
    this.tree.set(dir, names);
    names.set(path.slice(cut + 1), kind);
    if (!/^[A-Za-z]:$/.test(dir)) {
      this.add(dir, 'folder');
    }
  }
}
