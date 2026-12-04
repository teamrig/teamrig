// The runner `teamrig overlay install` starts npm and the load check through (docs/design/overlay.md, T6118): a program
// with an argument list and no shell, run in a folder of its own, since npm installs into the folder it runs in.
import { spawn } from 'node:child_process';
import type { Env } from '../core/home.ts';
import { endOf, type ShellEnd } from '../core/shell-end.ts';

/** One run in a folder: the program and its arguments, never read by a shell, the folder it runs in, and its environment. */
export interface FolderRun {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Env;
}

/** How a folder run ended, with the last of what it printed on each stream. */
export interface FolderRunResult {
  readonly end: ShellEnd;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a program in a folder to its end; rejects when the program cannot start. */
export type FolderRunner = (run: FolderRun) => Promise<FolderRunResult>;

/** An npm install on a slow link takes minutes; past this the run is stopped and the install fails, leaving nothing. */
export const FOLDER_RUN_TIMEOUT_MS = 10 * 60 * 1000;

/** What is kept of each stream: only the tail is ever shown, and npm's progress could otherwise grow without bound. */
export const FOLDER_RUN_KEPT_BYTES = 64 * 1024;

/** Keeps the last `limit` bytes written to it. */
class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > this.limit && this.chunks.length > 1) {
      const dropped = this.chunks.shift();
      this.size -= dropped === undefined ? 0 : dropped.length;
    }
  }

  /** The kept bytes as text: the cut, if any, falls at a chunk's start, never inside the last chunk. */
  text(): string {
    const joined = Buffer.concat(this.chunks);
    return joined.subarray(Math.max(0, joined.length - this.limit)).toString('utf8');
  }
}

/**
 * The real runner: `spawn` with no shell and no stdin, in the run's folder, hidden on Windows, stopped past `timeoutMs`.
 * The stop timer is our own, cleared on either end: spawn's `timeout` option clears its timer only on 'exit', which a
 * program that never started does not emit on Node 22 for Windows, so that timer held the process open for the whole
 * timeout after the run had already failed.
 */
export function nodeFolderRunner(timeoutMs: number = FOLDER_RUN_TIMEOUT_MS, keptBytes: number = FOLDER_RUN_KEPT_BYTES): FolderRunner {
  return (run) =>
    new Promise((resolve, reject) => {
      const child = spawn(run.program, [...run.args], { cwd: run.cwd, env: run.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const stop = setTimeout(() => child.kill(), timeoutMs);
      const stdout = new Tail(keptBytes);
      const stderr = new Tail(keptBytes);
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.once('error', (error) => {
        clearTimeout(stop);
        reject(error);
      });
      child.once('close', (code, signal) => {
        clearTimeout(stop);
        resolve({ end: endOf(code, signal), stdout: stdout.text(), stderr: stderr.text() });
      });
    });
}
