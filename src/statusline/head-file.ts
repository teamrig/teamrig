import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { GitRead } from '../core/git-run.ts';
import { onLocalDrive } from '../core/local-drive.ts';
import type { RepoState } from '../push-guard/push.ts';

/** The checked-out branch and commit of a folder, for a reader that only shows them, such as the status line. */
export type Checkout = Pick<RepoState, 'branch' | 'head'>;

/** What a repository's HEAD file says: a branch, another ref, a detached commit, or nothing this reader can trust. */
export type HeadFile =
  | { readonly kind: 'branch'; readonly name: string }
  | { readonly kind: 'commit'; readonly id: string }
  | { readonly kind: 'unreadable'; readonly reason: string };

/** The length `git rev-parse --short` gives a commit id in a repository too small to need a longer one. */
const SHORT_ID_LENGTH = 7;

/** At most this much of a HEAD or `.git` file is read: either holds one short line. */
const MAX_HEAD_BYTES = 1024;

/**
 * Reads a HEAD file's text as `git symbolic-ref --short -q HEAD` would answer: `ref: refs/heads/<name>` is the branch
 * `<name>`, any other ref keeps its full name, and a bare commit id is a detached HEAD. A reftable repository keeps the
 * real HEAD elsewhere and leaves `refs/heads/.invalid` in the file, so that, like any other text, is unreadable.
 */
export function parseHeadFile(text: string): HeadFile {
  const line = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
  const ref = /^ref:\s*(\S+)$/.exec(line)?.[1];
  if (ref !== undefined) {
    const name = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
    return name === '' || name === '.invalid' ? { kind: 'unreadable', reason: `HEAD names ${ref}, which git keeps elsewhere` } : { kind: 'branch', name };
  }
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(line) ? { kind: 'commit', id: line } : { kind: 'unreadable', reason: 'HEAD holds neither a ref nor a commit id' };
}

/** The git folder a `.git` file points at (`gitdir: <path>`, as in a worktree or a submodule), resolved against `base`. */
export function gitDirOfPointer(text: string, base: string): string | undefined {
  const path = /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1];
  return path === undefined ? undefined : resolve(base, path);
}

/** Where the folders under `dir` keep their git folder, read from the disk, so no git process is started. */
export interface HeadFileDisk {
  /** The kind of entry at `path`, or undefined when nothing is there. */
  kind(path: string): 'file' | 'folder' | undefined;
  /** At most the first `maxBytes` bytes of the file at `path`, or undefined when it cannot be read. */
  read(path: string, maxBytes: number): string | undefined;
}

/**
 * The checkout of `dir` read from the HEAD file of the repository holding it, with no git process (T6808): the status
 * line shows the branch on every refresh, and a git start there cost a process each time. It walks up from `dir` to
 * the first `.git` (a folder, or a file pointing at one), as git finds its repository. No repository reads as no
 * branch and no commit, as git's own answer there; a HEAD file it cannot read is a read git did not answer, which the
 * status line shows as nothing. A folder off this host's drives is never read (T3339).
 */
export function headFileCheckout(disk: HeadFileDisk, onDrive: (path: string) => boolean = onLocalDrive): Checkout {
  const headOf = (dir: string): HeadFile | undefined => {
    const gitDir = gitDirOf(disk, dir);
    if (gitDir === undefined) {
      return undefined;
    }
    const text = disk.read(join(gitDir, 'HEAD'), MAX_HEAD_BYTES);
    return text === undefined ? { kind: 'unreadable', reason: `no HEAD file in ${gitDir}` } : parseHeadFile(text);
  };
  return {
    branch: (dir): GitRead<string | undefined> => {
      if (!onDrive(dir)) {
        return { ok: false, reason: "the folder is off this host's drives, so its HEAD was not read" };
      }
      const head = headOf(dir);
      if (head?.kind === 'unreadable') {
        return { ok: false, reason: head.reason };
      }
      return { ok: true, value: head?.kind === 'branch' ? head.name : undefined };
    },
    head: (dir) => {
      const head = onDrive(dir) ? headOf(dir) : undefined;
      return head?.kind === 'commit' ? head.id.slice(0, SHORT_ID_LENGTH) : undefined;
    },
  };
}

/** The git folder of the repository holding `dir`: the nearest `.git` folder, or the one the nearest `.git` file names. */
function gitDirOf(disk: HeadFileDisk, dir: string): string | undefined {
  for (let folder = resolve(dir); ; folder = dirname(folder)) {
    const dotGit = join(folder, '.git');
    const kind = disk.kind(dotGit);
    if (kind === 'folder') {
      return dotGit;
    }
    if (kind === 'file') {
      const text = disk.read(dotGit, MAX_HEAD_BYTES);
      return text === undefined ? undefined : gitDirOfPointer(text, folder);
    }
    if (dirname(folder) === folder) {
      return undefined;
    }
  }
}

/**
 * The disk as node reads it: a failed read is no file, so a status line never breaks on one. Only a regular file is
 * read, and only its first bytes, so a named pipe or a huge file where HEAD should be cannot hold the status line.
 */
export const NODE_HEAD_FILE_DISK: HeadFileDisk = {
  kind: (path) => {
    try {
      const stat = statSync(path, { throwIfNoEntry: false });
      return stat === undefined ? undefined : stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : undefined;
    } catch {
      return undefined;
    }
  },
  read: (path, maxBytes) => {
    let fd: number | undefined;
    try {
      // The opened file's own stat, not the path's, so nothing can swap the file between the check and the read; a
      // non-blocking open where POSIX has one, so opening a named pipe cannot wait for a writer.
      fd = openSync(path, process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK);
      if (!fstatSync(fd).isFile()) {
        return undefined;
      }
      const buffer = Buffer.alloc(maxBytes);
      return buffer.toString('utf8', 0, readSync(fd, buffer, 0, maxBytes, 0));
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
      }
    }
  },
};

/** The checkout read from HEAD files on this host's disk. */
export const HEAD_FILE_CHECKOUT: Checkout = headFileCheckout(NODE_HEAD_FILE_DISK);
