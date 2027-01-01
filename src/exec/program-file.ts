import { realpath } from 'node:fs/promises';
import { isRecord } from '../core/guards.ts';
import { fileSha256 } from './runtime-pin.ts';

const SHA256 = /^[0-9a-f]{64}$/u;

/** A program's file as a request binds it: what a start is held to, beside the path the program resolves to. */
export interface ProgramFile {
  /** The file's real path: links followed. */
  readonly path: string;
  /** The SHA-256 of the file's bytes, as 64 lowercase hex digits. */
  readonly sha256: string;
}

/** Reads the file a program's path leads to. It hashes the file on every call: a cache keyed by what a writer controls could go stale. */
export interface ProgramProbe {
  /** The file at `path`, links followed; undefined when it is missing or cannot be read. */
  read(path: string): Promise<ProgramFile | undefined>;
}

/** The real files. Any failure to read is one answer, "cannot tell", as a caller refuses on it whatever its cause. */
export const NODE_PROGRAMS: ProgramProbe = {
  async read(path) {
    try {
      const real = await realpath(path);
      return { path: real, sha256: await fileSha256(real) };
    } catch {
      return undefined;
    }
  },
};

/** A program's file as the log stores it, or undefined when it is not one. */
export function readStoredProgramFile(raw: unknown): ProgramFile | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const { path, sha256 } = raw;
  return typeof path === 'string' && path.trim() !== '' && typeof sha256 === 'string' && SHA256.test(sha256) ? { path, sha256 } : undefined;
}
