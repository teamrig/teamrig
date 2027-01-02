import { posix } from 'node:path';
import type { FileBytes } from '../core/file-bytes.ts';
import type { Files } from '../core/files.ts';
import type { Clock } from '../core/lock.ts';
import type { PathKind, PathProbe } from '../core/path-probe.ts';

/**
 * In-memory `Files` for tests. Paths are compared after normalising separators to `/`. A file's stamp is its
 * size in bytes and the number of the change that last set it, counted over every file; it was modified at the
 * clock's time of that change (the epoch, without a clock). A folder exists while files are below it, or once made.
 */
export class MemoryFiles implements Files {
  private readonly contents = new Map<string, string>();
  /** The exact bytes of each file written as bytes; its text in `contents` is those bytes read as UTF-8, as on disk. */
  private readonly raw = new Map<string, Uint8Array>();
  private readonly folders = new Set<string>();
  private readonly links = new Map<string, string>();
  private readonly changedBy = new Map<string, number>();
  private readonly changedAt = new Map<string, number>();
  private readonly denied = new Set<string>();
  private readonly clock: Clock;
  private changes = 0;

  constructor(initial: Readonly<Record<string, string>> = {}, clock: Clock = EPOCH) {
    this.clock = clock;
    for (const [path, text] of Object.entries(initial)) {
      this.put(normalisePath(path), text);
    }
  }

  /** The current text of a file, for assertions. */
  get(path: string): string | undefined {
    return this.contents.get(normalisePath(path));
  }

  paths(): string[] {
    return [...this.contents.keys()].sort();
  }

  async read(path: string): Promise<string | undefined> {
    if (this.denied.has(normalisePath(path))) {
      throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: 'EACCES' });
    }
    return this.get(path);
  }

  /** Makes `read` of a path fail as a file the process may not open does on disk; the file stays listed and sized. */
  denyRead(path: string): void {
    this.denied.add(normalisePath(path));
  }

  async readTail(path: string, maxBytes: number): Promise<string | undefined> {
    const bytes = this.bytesOf(normalisePath(path));
    return bytes === undefined ? undefined : Buffer.from(bytes.subarray(Math.max(0, bytes.length - maxBytes))).toString('utf8');
  }

  /** Every file held here is a regular one, so only a missing path gives undefined. */
  async readHead(path: string, maxBytes: number): Promise<string | undefined> {
    const bytes = this.bytesOf(normalisePath(path));
    return bytes === undefined ? undefined : Buffer.from(bytes.subarray(0, maxBytes)).toString('utf8');
  }

  /** The file's exact bytes: those it was written with as bytes, else its text as UTF-8; `denyRead` fails it too. */
  async readBytes(path: string): Promise<Uint8Array | undefined> {
    const key = normalisePath(path);
    if (this.denied.has(key)) {
      throw Object.assign(new Error(`EACCES: permission denied, open '${path}'`), { code: 'EACCES' });
    }
    return this.bytesOf(key);
  }

  /** Writes the file's exact bytes, any bytes at all; with `exclusive`, only where no file is yet (false when one is). */
  async writeBytes(path: string, bytes: Uint8Array, exclusive: boolean): Promise<boolean> {
    const key = normalisePath(path);
    if (exclusive && this.contents.has(key)) {
      return false;
    }
    this.putBytes(key, bytes);
    return true;
  }

  async append(path: string, text: string): Promise<void> {
    const key = normalisePath(path);
    this.put(key, (this.contents.get(key) ?? '') + text);
  }

  async write(path: string, text: string): Promise<void> {
    this.put(normalisePath(path), text);
  }

  /** Nothing holds a file here, so there is one attempt and `may` is asked once. */
  async writeWhile(path: string, text: string, may: () => boolean): Promise<boolean> {
    if (!may()) {
      return false;
    }
    await this.write(path, text);
    return true;
  }

  async createExclusive(path: string, text: string): Promise<boolean> {
    const key = normalisePath(path);
    if (this.contents.has(key)) {
      return false;
    }
    this.put(key, text);
    return true;
  }

  /** Whether the folder was made with `makeFolder`, for a folder no file is below yet. */
  madeFolder(path: string): boolean {
    return this.folders.has(normalisePath(path).replace(/\/$/, ''));
  }

  async list(dir: string): Promise<string[]> {
    const prefix = `${normalisePath(dir).replace(/\/$/, '')}/`;
    const names = new Set<string>();
    for (const key of [...this.contents.keys(), ...this.folders]) {
      if (key.startsWith(prefix)) {
        const first = key.slice(prefix.length).split('/')[0];
        if (first !== undefined && first !== '') {
          names.add(first);
        }
      }
    }
    return [...names].sort();
  }

  async makeFolder(path: string): Promise<void> {
    const key = normalisePath(path).replace(/\/$/, '');
    const blocking = [...this.contents.keys()].find((file) => file === key || key.startsWith(`${file}/`));
    if (blocking !== undefined) {
      throw new Error(`${blocking} is a file, so ${path} cannot be a folder`);
    }
    this.folders.add(key);
  }

  async remove(path: string): Promise<boolean> {
    const key = normalisePath(path);
    this.changedBy.delete(key);
    this.changedAt.delete(key);
    this.raw.delete(key);
    return this.contents.delete(key);
  }

  async removeWhile(path: string, may: () => boolean): Promise<boolean> {
    return may() && (await this.remove(path));
  }

  /** Removes a made folder nothing is below; a folder with files below it is not empty, so it stays. */
  async removeFolder(path: string): Promise<boolean> {
    const key = normalisePath(path).replace(/\/$/, '');
    if ([...this.contents.keys(), ...this.folders].some((held) => held.startsWith(`${key}/`))) {
      return false;
    }
    return this.folders.delete(key);
  }

  /** Removes a folder with every file and folder below it, as a recursive removal on disk would; for a fake tree port. */
  removeAll(path: string): void {
    const root = normalisePath(path);
    for (const key of [...this.contents.keys()].filter((file) => isAtOrBelow(file, root))) {
      this.contents.delete(key);
      this.changedBy.delete(key);
      this.changedAt.delete(key);
      this.raw.delete(key);
    }
    for (const folder of [...this.folders].filter((made) => isAtOrBelow(made, root))) {
      this.folders.delete(folder);
    }
  }

  async move(from: string, to: string): Promise<boolean> {
    const source = normalisePath(from);
    const target = normalisePath(to);
    const moving = [...this.contents].filter(([key]) => isAtOrBelow(key, source));
    const folders = [...this.folders].filter((folder) => isAtOrBelow(folder, source));
    if (moving.length === 0 && folders.length === 0) {
      return false;
    }
    if ([...this.contents.keys(), ...this.folders].some((key) => isAtOrBelow(key, target))) {
      throw new Error(`${to} exists already; a move never replaces it`);
    }
    for (const [key, text] of moving) {
      const bytes = this.raw.get(key);
      await this.remove(key);
      const moved = `${target}${key.slice(source.length)}`;
      if (bytes === undefined) {
        this.put(moved, text);
      } else {
        this.putBytes(moved, bytes);
      }
    }
    for (const folder of folders) {
      this.folders.delete(folder);
      this.folders.add(`${target}${folder.slice(source.length)}`);
    }
    return true;
  }

  async stamp(path: string): Promise<string | undefined> {
    const key = normalisePath(path);
    const size = this.sizeOf(key);
    return size === undefined ? undefined : `${size}:${this.changedBy.get(key) ?? 0}`;
  }

  async modifiedAt(path: string): Promise<number | undefined> {
    return this.changedAt.get(normalisePath(path));
  }

  async size(path: string): Promise<number | undefined> {
    return this.sizeOf(normalisePath(path));
  }

  /**
   * Puts a link at `path` to `target`, a file or a folder, as a symlink or a junction would be. Only `realPath` and
   * `isPlainFile` see it; the other calls take `path` as it is written.
   */
  link(path: string, target: string): void {
    this.links.set(normalisePath(path), normalisePath(target));
  }

  /** Each link `link` put anywhere below the folder `dir`, as its path from `dir` with `/` between names. */
  linksUnder(dir: string): string[] {
    const prefix = `${normalisePath(dir).replace(/\/$/, '')}/`;
    return [...this.links.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  }

  /**
   * Where `path` leads with every link on the way resolved, or undefined when nothing is held there. The first name
   * stands as written (`C:` of a drive path, `''` of a root one), so a Windows path resolves to itself.
   */
  async realPath(path: string): Promise<string | undefined> {
    let resolved = '';
    for (const [index, part] of normalisePath(path).split('/').entries()) {
      const next = index === 0 ? part : `${resolved}/${part}`;
      resolved = this.links.get(next) ?? next;
    }
    return this.holds(resolved) ? resolved : undefined;
  }

  async isPlainFile(path: string): Promise<boolean> {
    const key = normalisePath(path);
    return !this.links.has(key) && this.contents.has(key);
  }

  /** Whether a file, a made folder or a folder with files below it is at `key`. */
  private holds(key: string): boolean {
    return [...this.contents.keys(), ...this.folders].some((held) => isAtOrBelow(held, key));
  }

  private put(key: string, text: string): void {
    this.changes += 1;
    this.contents.set(key, text);
    this.raw.delete(key);
    this.changedBy.set(key, this.changes);
    this.changedAt.set(key, this.clock.now());
  }

  private putBytes(key: string, bytes: Uint8Array): void {
    this.put(key, Buffer.from(bytes).toString('utf8'));
    this.raw.set(key, Uint8Array.from(bytes));
  }

  private bytesOf(key: string): Uint8Array | undefined {
    const bytes = this.raw.get(key);
    if (bytes !== undefined) {
      return Uint8Array.from(bytes);
    }
    const text = this.contents.get(key);
    return text === undefined ? undefined : new TextEncoder().encode(text);
  }

  private sizeOf(key: string): number | undefined {
    const bytes = this.raw.get(key);
    if (bytes !== undefined) {
      return bytes.length;
    }
    const text = this.contents.get(key);
    return text === undefined ? undefined : Buffer.byteLength(text, 'utf8');
  }
}

/** `FileBytes` over a `MemoryFiles`, byte for byte: a file written as bytes reads back exactly, an image as well as text. */
export function memoryFileBytes(files: MemoryFiles): FileBytes {
  return {
    read: async (path) => files.readBytes(path),
    write: async (path, bytes) => {
      await files.writeBytes(path, bytes, false);
    },
    createExclusive: async (path, bytes) => files.writeBytes(path, bytes, true),
  };
}

/** Whether the file `key` is the path `path` or lies in the folder at it. */
function isAtOrBelow(key: string, path: string): boolean {
  return key === path || key.startsWith(`${path}/`);
}

/** A clock that stays at the epoch, for files whose change times no test reads. */
const EPOCH: Clock = { now: () => 0 };

/** A `PathProbe` over a `MemoryFiles`: a path that holds text is a file, a made path or one with files below it a folder. */
export class MemoryPathProbe implements PathProbe {
  private readonly files: MemoryFiles;

  constructor(files: MemoryFiles) {
    this.files = files;
  }

  async kind(path: string): Promise<PathKind> {
    if (this.files.get(path) !== undefined) {
      return 'file';
    }
    return this.files.madeFolder(path) || (await this.files.list(path)).length > 0 ? 'folder' : 'none';
  }
}

/** A path compared the way `MemoryFiles` keys it: forward slashes, normalised. */
export function normalisePath(path: string): string {
  return posix.normalize(path.replaceAll('\\', '/'));
}
