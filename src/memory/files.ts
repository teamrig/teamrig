import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import type { MemoryFile } from './audit.ts';

/** The paths of a memory folder's plain `.md` files, the index left out: a link or a folder is not a memory file. */
export async function memoryFilePaths(files: Files, folder: string, indexPath: string | undefined): Promise<readonly { readonly name: string; readonly path: string }[]> {
  const found: { name: string; path: string }[] = [];
  for (const name of await files.list(folder)) {
    const path = join(folder, name);
    if (name.endsWith('.md') && path !== indexPath && (await files.isPlainFile(path))) {
      found.push({ name, path });
    }
  }
  return found;
}

/** The files of a memory folder with their texts; one gone since the listing is left out. */
export async function memoryFiles(files: Files, folder: string, indexPath: string): Promise<MemoryFile[]> {
  const found: MemoryFile[] = [];
  for (const { name, path } of await memoryFilePaths(files, folder, indexPath)) {
    const text = await files.read(path);
    if (text !== undefined) {
      found.push({ name, text, size: (await files.size(path)) ?? text.length, modifiedAt: (await files.modifiedAt(path)) ?? 0 });
    }
  }
  return found;
}
