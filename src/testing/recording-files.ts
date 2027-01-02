import type { Files } from '../core/files.ts';
import { normalisePath } from './memory-files.ts';

/**
 * `Files` over another `Files` that notes the path of every call that can change the disk, for a spec that holds a run
 * to the paths it may write. A lock shows too: it is a file made and removed. Every call passes through.
 */
export class RecordingFiles implements Files {
  private readonly inner: Files;
  private readonly changed = new Set<string>();

  constructor(inner: Files) {
    this.inner = inner;
  }

  /** The paths changed so far, each once, sorted, with `/` between folders. */
  written(): readonly string[] {
    return [...this.changed].sort();
  }

  read(path: string): Promise<string | undefined> {
    return this.inner.read(path);
  }

  readTail(path: string, maxBytes: number): Promise<string | undefined> {
    return this.inner.readTail(path, maxBytes);
  }

  readHead(path: string, maxBytes: number): Promise<string | undefined> {
    return this.inner.readHead(path, maxBytes);
  }

  append(path: string, text: string): Promise<void> {
    this.note(path);
    return this.inner.append(path, text);
  }

  write(path: string, text: string): Promise<void> {
    this.note(path);
    return this.inner.write(path, text);
  }

  writeWhile(path: string, text: string, may: () => boolean): Promise<boolean> {
    return this.inner.writeWhile(path, text, this.notedIfAllowed(path, may));
  }

  createExclusive(path: string, text: string): Promise<boolean> {
    this.note(path);
    return this.inner.createExclusive(path, text);
  }

  list(dir: string): Promise<string[]> {
    return this.inner.list(dir);
  }

  makeFolder(path: string): Promise<void> {
    this.note(path);
    return this.inner.makeFolder(path);
  }

  remove(path: string): Promise<boolean> {
    this.note(path);
    return this.inner.remove(path);
  }

  removeWhile(path: string, may: () => boolean): Promise<boolean> {
    return this.inner.removeWhile(path, this.notedIfAllowed(path, may));
  }

  removeFolder(path: string): Promise<boolean> {
    this.note(path);
    return this.inner.removeFolder(path);
  }

  move(from: string, to: string): Promise<boolean> {
    this.note(from);
    this.note(to);
    return this.inner.move(from, to);
  }

  stamp(path: string): Promise<string | undefined> {
    return this.inner.stamp(path);
  }

  modifiedAt(path: string): Promise<number | undefined> {
    return this.inner.modifiedAt(path);
  }

  size(path: string): Promise<number | undefined> {
    return this.inner.size(path);
  }

  realPath(path: string): Promise<string | undefined> {
    return this.inner.realPath(path);
  }

  isPlainFile(path: string): Promise<boolean> {
    return this.inner.isPlainFile(path);
  }

  /** `may`, noting the path at each yes: a change that was told no changes nothing, so it is not noted. */
  private notedIfAllowed(path: string, may: () => boolean): () => boolean {
    return () => {
      const allowed = may();
      if (allowed) {
        this.note(path);
      }
      return allowed;
    };
  }

  private note(path: string): void {
    this.changed.add(normalisePath(path));
  }
}
