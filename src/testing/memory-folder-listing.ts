import { posix } from 'node:path';
import type { FolderEntry, FolderListing } from '../core/folder-walk.ts';
import { normalisePath, type MemoryFiles } from './memory-files.ts';

/**
 * A `FolderListing` over a `MemoryFiles`: a link the files hold is a link, a path that holds text a file, and a made
 * folder or one with files or links below it a folder. A link shadows anything written below its path, as on disk.
 */
export class MemoryFolderListing implements FolderListing {
  private readonly files: MemoryFiles;

  constructor(files: MemoryFiles) {
    this.files = files;
  }

  async entries(dir: string): Promise<readonly FolderEntry[]> {
    const under = this.files.linksUnder(dir);
    const links = new Set(under.filter((path) => !path.includes('/')));
    // A folder holding nothing but a link still shows, as it does on disk.
    const linkFolders = under.filter((path) => path.includes('/')).map((path) => path.slice(0, path.indexOf('/')));
    const names = new Set([...(await this.files.list(dir)), ...links, ...linkFolders]);
    return [...names].sort().map((name): FolderEntry => {
      if (links.has(name)) {
        return { name, kind: 'link' };
      }
      return { name, kind: this.files.get(posix.join(normalisePath(dir), name)) === undefined ? 'folder' : 'file' };
    });
  }
}
