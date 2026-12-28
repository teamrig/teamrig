import { join } from 'node:path';
import { isTemporaryName, type Files } from '../core/files.ts';
import { errorMessage, isRecord, numberField, stringField } from '../core/guards.ts';

/** The format of the pointer and of the index file it names: raised with any change an older reader would misread. */
export const RECALL_FORMAT = 1;

const POINTER = 'current.json';

/** An index file's name, also held to it when read from the pointer, so a pointer never names a file elsewhere. */
const INDEX_FILE = /^index-[A-Za-z0-9-]{1,64}\.sqlite$/;

/** An index file or what SQLite may leave beside one. */
const BUILD_LEFTOVER = /^index-[A-Za-z0-9-]{1,64}\.sqlite(?:-journal|-wal|-shm)?$/;

/** Which index file is in use, or why none is. */
export type PointerRead =
  | { readonly state: 'read'; readonly file: string; readonly builtAt: number }
  | { readonly state: 'missing' }
  | { readonly state: 'damaged'; readonly why: string }
  | { readonly state: 'other-format'; readonly format: number };

/** The lock file one build at a time holds, beside the index files. */
export function buildLockPath(folder: string): string {
  return join(folder, 'build.lock');
}

/**
 * The folder of the index files (`TeamPaths.recall`): a new file for each build, and the small pointer that names the
 * one in use. Moving the pointer is one atomic write, so a reader meets the old index or the new one, never a half.
 */
export class IndexFolder {
  readonly folder: string;
  private readonly files: Files;

  constructor(files: Files, folder: string) {
    this.files = files;
    this.folder = folder;
  }

  pathOf(file: string): string {
    return join(this.folder, file);
  }

  /** The name of a new build's file; `id` is unique to the build. */
  fileOf(id: string): string {
    const file = `index-${id}.sqlite`;
    if (!INDEX_FILE.test(file)) {
      throw new Error(`"${id}" does not fit an index file's name`);
    }
    return file;
  }

  async current(): Promise<PointerRead> {
    let value: unknown;
    try {
      const text = await this.files.read(this.pathOf(POINTER));
      if (text === undefined) {
        return { state: 'missing' };
      }
      value = JSON.parse(text);
    } catch (error) {
      return { state: 'damaged', why: `the pointer does not read: ${errorMessage(error)}` };
    }
    const format = isRecord(value) ? numberField(value, 'v') : undefined;
    if (!isRecord(value) || format === undefined) {
      return { state: 'damaged', why: 'the pointer holds no format' };
    }
    if (format !== RECALL_FORMAT) {
      return { state: 'other-format', format };
    }
    const file = stringField(value, 'file');
    const builtAt = numberField(value, 'builtAt');
    if (file === undefined || !INDEX_FILE.test(file) || builtAt === undefined) {
      return { state: 'damaged', why: 'the pointer names no index file' };
    }
    return { state: 'read', file, builtAt };
  }

  /** Takes `file` into use. */
  async point(file: string, builtAt: number): Promise<void> {
    await this.files.write(this.pathOf(POINTER), `${JSON.stringify({ v: RECALL_FORMAT, file, builtAt })}\n`);
  }

  /**
   * Removes every index file but the one in use, and how many the system would not remove: Windows refuses one a reader
   * holds open. Only for the holder of the build lock: under it no other build runs, so each such file is an old build
   * or what a build that died left. While the pointer does not read, or is of another format, the file in use is not
   * known, so nothing is removed. Cleaning up never fails a build.
   */
  async sweep(): Promise<number> {
    let left = 0;
    try {
      const current = await this.current();
      if (current.state === 'other-format' || current.state === 'damaged') {
        return 0;
      }
      const kept = current.state === 'read' ? current.file : undefined;
      for (const name of await this.files.list(this.folder)) {
        const leftover = BUILD_LEFTOVER.test(name) || (name.startsWith(`${POINTER}.`) && isTemporaryName(name));
        if (leftover && (kept === undefined || !name.startsWith(kept)) && !(await this.drop(name))) {
          left += 1;
        }
      }
    } catch {
      // A folder that does not list leaves the old files to the next build.
    }
    return left;
  }

  /** Removes one file of the folder; false when the system refuses. */
  async drop(file: string): Promise<boolean> {
    try {
      await this.files.remove(this.pathOf(file));
      return true;
    } catch {
      return false;
    }
  }
}
