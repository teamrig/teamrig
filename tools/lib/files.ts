import { closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';

/** The file's UTF-8 text, or undefined when nothing exists at `path`. */
export function readTextIfPresent(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

/** What a stat says about one file: whether it is a regular file, and which one (device and inode). */
export interface FileIdentity {
  readonly isFile: boolean;
  readonly dev: bigint;
  readonly ino: bigint;
}

/** The file-system calls `readRegularFile` makes, so a spec can stage a link or a swap on any OS. */
export interface RegularFileReads {
  /** The path's own entry, a link not followed; undefined when nothing is there. */
  lstat(path: string): FileIdentity | undefined;
  open(path: string): number;
  fstat(fd: number): FileIdentity;
  read(fd: number): Buffer;
  close(fd: number): void;
}

const identity = (stats: { isFile(): boolean; dev: bigint; ino: bigint }): FileIdentity => ({ isFile: stats.isFile(), dev: stats.dev, ino: stats.ino });

export const NODE_READS: RegularFileReads = {
  lstat: (path) => {
    const stats = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return stats === undefined ? undefined : identity(stats);
  },
  open: (path) => openSync(path, 'r'),
  fstat: (fd) => identity(fstatSync(fd, { bigint: true })),
  read: (fd) => readFileSync(fd),
  close: (fd) => closeSync(fd),
};

/**
 * The bytes of the regular file at `path`, or undefined when the path is no regular file: nothing there, a folder, or
 * a symbolic link, which is never followed out of the folder being read. The opened file must be the one the path
 * named when checked (same device and inode), so a swap between the check and the open reads nothing.
 */
export function readRegularFile(path: string, reads: RegularFileReads = NODE_READS): Buffer | undefined {
  const named = reads.lstat(path);
  if (named?.isFile !== true) return undefined;
  const fd = reads.open(path);
  try {
    const opened = reads.fstat(fd);
    return opened.isFile && opened.dev === named.dev && opened.ino === named.ino ? reads.read(fd) : undefined;
  } finally {
    reads.close(fd);
  }
}
