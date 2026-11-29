import { join } from 'node:path';
import type { Clock } from '../core/lock.ts';
import type { Files } from '../core/files.ts';
import { isRecord } from '../core/guards.ts';
import { MS_PER_HOUR } from '../core/time.ts';

/**
 * The sandbox writer's results (T6012, security verdict T6013 C6): the hook runs a model's `teamrig` call outside the
 * sandbox, stores what it printed and its exit code here under the host's tool-call id, and rewrites the call to
 * `teamrig result <id>`, which prints it back. A result is read from the caller's own folder only, holds no
 * environment, and is gone after {@link RESULT_HOURS} hours; a retried hook finds the stored one and never runs the
 * command twice.
 */

/** How long a result is kept: long past any host's retry of the same call, short enough that the folder stays small. */
export const RESULT_HOURS = 24;

/** A host's tool-call id, such as `toolu_01Ab...` or `call_9x...`: letters, digits, `_` and `-`, so it is one plain file name. */
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** The file ending every result has. */
const ENDING = '.json';

/** What one writer run printed, and how it ended. */
export interface WriterResult {
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  readonly code: number;
  /** When it ran, in ms since the epoch. */
  readonly at: number;
}

/** True when `id` is a host tool-call id the store keeps a result under. */
export function isCallId(id: string): boolean {
  return CALL_ID.test(id);
}

/** The caller's own results folder: `<team state>/results/<session>`. */
export function resultsFolder(state: string, session: string): string {
  return join(state, 'results', session);
}

function lines(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((line) => typeof line === 'string') ? value : undefined;
}

/** The result a file holds, or undefined when it is not one. */
function resultOf(text: string): WriterResult | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) {
    return undefined;
  }
  const stdout = lines(parsed['stdout']);
  const stderr = lines(parsed['stderr']);
  const { code, at } = parsed;
  return stdout !== undefined && stderr !== undefined && typeof code === 'number' && Number.isInteger(code) && typeof at === 'number'
    ? { stdout, stderr, code, at }
    : undefined;
}

/** The results kept in a folder, read and dropped once older than {@link RESULT_HOURS}. */
export class WriterResults {
  private readonly files: Files;
  private readonly clock: Clock;
  private readonly folder: string;

  constructor(files: Files, clock: Clock, folder: string) {
    this.files = files;
    this.clock = clock;
    this.folder = folder;
  }

  private pathOf(id: string): string {
    if (!isCallId(id)) {
      throw new Error(`not a tool-call id: ${id}`);
    }
    return join(this.folder, `${id}${ENDING}`);
  }

  private fresh(result: WriterResult): boolean {
    return this.clock.now() - result.at < RESULT_HOURS * MS_PER_HOUR;
  }

  /** The stored result of call `id`, or undefined when there is none, it is not a call id, or it is too old. */
  async read(id: string): Promise<WriterResult | undefined> {
    if (!isCallId(id)) {
      return undefined;
    }
    const text = await this.files.read(this.pathOf(id));
    const result = text === undefined ? undefined : resultOf(text);
    return result !== undefined && this.fresh(result) ? result : undefined;
  }

  /** Stores call `id`'s result, stamped now, and drops the folder's results that are too old. */
  async write(id: string, result: Omit<WriterResult, 'at'>): Promise<void> {
    const path = this.pathOf(id);
    await this.prune();
    await this.files.write(path, JSON.stringify({ stdout: result.stdout, stderr: result.stderr, code: result.code, at: this.clock.now() }));
  }

  /** Removes every result past {@link RESULT_HOURS}, and any file there that is no result. */
  async prune(): Promise<void> {
    for (const name of await this.files.list(this.folder)) {
      if (!name.endsWith(ENDING)) {
        continue;
      }
      const path = join(this.folder, name);
      const text = await this.files.read(path);
      const result = text === undefined ? undefined : resultOf(text);
      if (result === undefined || !this.fresh(result)) {
        await this.files.remove(path);
      }
    }
  }
}
