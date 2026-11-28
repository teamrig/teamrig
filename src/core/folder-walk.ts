import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from './guards.ts';

/**
 * A folder walk that never follows a link (T5950): `team export` copies what lies under a team's folder, and a link
 * (a symlink or a Windows junction) there points somewhere a bundle must not reach, so it is named, never entered.
 */

/** What is at a path as lstat sees it. */
export type FolderEntryKind = 'file' | 'folder' | 'link' | 'other';

export interface FolderEntry {
  readonly name: string;
  readonly kind: FolderEntryKind;
}

/** A folder's entries, each with its kind as lstat sees it; empty when the folder does not exist. */
export interface FolderListing {
  entries(dir: string): Promise<readonly FolderEntry[]>;
}

function kindOfStats(stats: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }): FolderEntryKind {
  return stats.isSymbolicLink() ? 'link' : stats.isDirectory() ? 'folder' : stats.isFile() ? 'file' : 'other';
}

/** The real filesystem through Node, which reads a Windows junction as a link as it does a symlink. */
export const NODE_FOLDER_LISTING: FolderListing = {
  async entries(dir) {
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        return [];
      }
      throw error;
    }
    const entries: FolderEntry[] = [];
    for (const dirent of dirents) {
      // Windows marks every reparse point a link in a folder listing, a cloud placeholder too; lstat tells a real
      // link (a symlink or a junction) from a file or folder that only carries one.
      const kind = dirent.isSymbolicLink() ? kindOfStats(await lstat(join(dir, dirent.name))) : kindOfStats(dirent);
      entries.push({ name: dirent.name, kind });
    }
    return entries;
  },
};

/** Every path under a folder by kind, in name order: the regular files, and the links and other entries left unwalked. */
export interface WalkedFolder {
  readonly files: readonly string[];
  readonly links: readonly string[];
  readonly others: readonly string[];
}

/** Walks `root` depth first, entering real folders only; `joinPath` joins as the listing's OS does. */
export async function walkFolder(listing: FolderListing, root: string, joinPath: (dir: string, name: string) => string = join): Promise<WalkedFolder> {
  const files: string[] = [];
  const links: string[] = [];
  const others: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    const entries = [...(await listing.entries(dir))].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = joinPath(dir, entry.name);
      if (entry.kind === 'folder') {
        await visit(path);
      } else if (entry.kind === 'file') {
        files.push(path);
      } else if (entry.kind === 'link') {
        links.push(path);
      } else {
        others.push(path);
      }
    }
  };
  await visit(root);
  return { files, links, others };
}
