import { readdirSync, type Dirent } from 'node:fs';
import type { FolderEntry, FolderEntryKind } from '../core/folder-walk.ts';
import { errorCode } from '../core/guards.ts';
import { globRegExp, hasWildcard } from './glob.ts';
import { normalisePath } from './paths.ts';

/**
 * A folder's entries as the secret guard reads them, synchronously as it runs: empty for a folder that is not there
 * (or is a file), undefined for one it cannot read.
 */
export interface GuardFolders {
  entries(dir: string): readonly FolderEntry[] | undefined;
}

/** For a call whose folders are not on this host: no walk settles a glob, so the guard reads the glob's text alone. */
export const NO_FOLDERS: GuardFolders = { entries: () => undefined };

function kindOf(dirent: Dirent): FolderEntryKind {
  return dirent.isSymbolicLink() ? 'link' : dirent.isDirectory() ? 'folder' : dirent.isFile() ? 'file' : 'other';
}

/** This host's disk. A Windows junction reads as a link, as a symlink does. */
export const DISK_FOLDERS: GuardFolders = {
  entries(dir) {
    try {
      return readdirSync(dir, { withFileTypes: true }).map((dirent) => ({ name: dirent.name, kind: kindOf(dirent) }));
    } catch (error) {
      const code = errorCode(error);
      return code === 'ENOENT' || code === 'ENOTDIR' ? [] : undefined;
    }
  },
};

/**
 * The most entries one walk reads before it gives up. A glob under a source folder (`docs/**`, `tools/ship/*.ts`)
 * meets a few hundred; one at any depth below a repository's root meets its dependencies and stops here.
 */
export const MAX_GLOB_WALK_ENTRIES = 5_000;

/**
 * The files below `base` that the plain Grep glob `glob` (one `{a,b}` alternative, spelled out) picks, as ripgrep
 * picks them: at any depth by the file's name when `anyDepth` (the glob held no `/`), else by its path from `base`,
 * a leading `/` only anchoring. Every file the glob fits counts, hidden and ignored ones too, since an include glob
 * overrides ripgrep's ignore rules; case is ignored, which picks more, the safe side. Undefined when the walk cannot
 * settle it, so the caller reads the glob's text instead: a link met on the way (the walk never follows one, and
 * cannot tell where it leads), a folder it cannot read, a `.` or `..` part, a glob ending in `/`, or more than `limit`
 * entries.
 */
export function globFiles(base: string, glob: string, anyDepth: boolean, folders: GuardFolders, limit: number = MAX_GLOB_WALK_ENTRIES): string[] | undefined {
  const relative = anyDepth ? glob : glob.replace(/^\/+/, '');
  const parts = relative.split('/');
  if (relative === '' || relative.endsWith('/') || parts.some((part) => part === '.' || part === '..')) {
    return undefined;
  }
  const pattern = globRegExp(anyDepth ? `**/${relative}` : relative, { ignoreCase: true, dotfiles: true, sets: 'ripgrep' });
  // Folders the glob spells out are walked into directly; a glob with no `**` reaches no deeper than its own parts.
  const spelled = anyDepth ? [] : spelledFolders(parts);
  const maxDepth = anyDepth || parts.some((part) => part.includes('**')) ? Infinity : parts.length - 1;
  const root = normalisePath(base);
  const picked: string[] = [];
  const pending: { readonly dir: string; readonly path: string; readonly depth: number }[] = [
    { dir: [root, ...spelled].join('/'), path: spelled.join('/'), depth: spelled.length },
  ];
  let seen = 0;
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const entries = folders.entries(next.dir);
    if (entries === undefined) {
      return undefined;
    }
    seen += entries.length;
    if (seen > limit) {
      return undefined;
    }
    for (const entry of entries) {
      const path = next.path === '' ? entry.name : `${next.path}/${entry.name}`;
      if (entry.kind === 'link') {
        return undefined;
      }
      if (entry.kind === 'folder') {
        if (next.depth + 1 <= maxDepth) {
          pending.push({ dir: `${next.dir}/${entry.name}`, path, depth: next.depth + 1 });
        }
      } else if (pattern.test(path)) {
        picked.push(`${next.dir}/${entry.name}`);
      }
    }
  }
  return picked;
}

/** The folders a glob's path spells out before its first wildcard, its last part, the file's name, left out. */
function spelledFolders(parts: readonly string[]): string[] {
  const folders = parts.slice(0, -1);
  const firstWild = folders.findIndex((part) => hasWildcard(part, 'ripgrep'));
  return firstWild === -1 ? folders : folders.slice(0, firstWild);
}
