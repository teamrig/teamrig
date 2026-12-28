import type { Files } from '../core/files.ts';
import { isRecord } from '../core/guards.ts';
import type { Clock } from '../core/lock.ts';

/**
 * How long, once a line's wait on a busy CPU ran out, its steps start without another one. On a host that stays busy a
 * wait per step adds up past what the line can start, and each look is itself slow there.
 */
export const CPU_PASS_MS = 30 * 60_000;

export interface CpuWaitFilePorts {
  readonly files: Files;
  readonly clock: Clock;
}

/** When the wait `text` describes began, in ms; undefined when the text is no such record. */
function parseSince(text: string): number | undefined {
  try {
    const value: unknown = JSON.parse(text);
    const since = isRecord(value) && typeof value['since'] === 'string' ? Date.parse(value['since']) : Number.NaN;
    return Number.isNaN(since) ? undefined : since;
  } catch {
    return undefined;
  }
}

/**
 * The host line's one wait on a busy CPU, `<lock>.cpu-wait` (T7734): when it began, shared by every step in line, so
 * the steps behind the one that waited it out do not each wait again. It counts for the wait's bound and
 * `CPU_PASS_MS` after it, or until a look finds the CPU idle enough. A file the host refuses to read, write or remove
 * never fails a step: each step also bounds its own wait.
 */
export class CpuWaitFile {
  private readonly path: string;
  private readonly ports: CpuWaitFilePorts;

  constructor(path: string, ports: CpuWaitFilePorts) {
    this.path = path;
    this.ports = ports;
  }

  /** When the line's wait of at most `boundMs` began; undefined with none, or one whose pass is over or that a changed clock puts ahead of now. */
  async since(boundMs: number): Promise<number | undefined> {
    const text = await this.ports.files.read(this.path).catch(() => undefined);
    const since = text === undefined ? undefined : parseSince(text);
    const age = since === undefined ? -1 : this.ports.clock.now() - since;
    return age >= 0 && age < boundMs + CPU_PASS_MS ? since : undefined;
  }

  /** Starts the line's wait at `since`. */
  async begin(since: number): Promise<void> {
    await this.ports.files.write(this.path, JSON.stringify({ since: new Date(since).toISOString() })).catch(() => undefined);
  }

  /** Ends the line's wait: the CPU was idle enough. */
  async end(): Promise<void> {
    await this.ports.files.remove(this.path).catch(() => undefined);
  }
}
