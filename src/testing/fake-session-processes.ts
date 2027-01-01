import type { EndHow, EndOutcome, FeedOutcome, FeedRequest, LineageLookup, ListedProcess, ProcessInfo, SessionProcesses } from '../open/session-processes.ts';

/** What a listing says of a process's CPU time and age. */
export type ProcessUsage = Pick<ListedProcess, 'cpuMs' | 'ageMs'>;

/**
 * A process table in memory: only the processes added run, ending one also ends every process it started
 * (as the start-checked sweep does), and each look at a process, end and fed program is recorded. Feeding a program gives
 * the outcome set for its command, by default `done`.
 */
export class FakeSessionProcesses implements SessionProcesses {
  readonly parentPid: number;
  readonly described: number[] = [];
  /** Each pid whose starters were listed. */
  readonly lineages: number[] = [];
  readonly ends: { readonly pid: number; readonly how: EndHow }[] = [];
  readonly fed: FeedRequest[] = [];
  private readonly running = new Map<number, ProcessInfo>();
  private readonly starts = new Map<number, number>();
  private readonly usage = new Map<number, ProcessUsage>();
  private readonly endFailures = new Map<number, string>();
  private readonly lingering = new Set<number>();
  private readonly feedOutcomes = new Map<string, FeedOutcome>();
  private childrenHidden = false;
  private endsOne = false;
  /** Why the system will not list a process's starters; undefined while it does. */
  private lineageFailure: string | undefined;
  private listingHidden = false;
  private failingLookups = 0;
  private badLineages: { count: number; how: 'failed' | 'short' } = { count: 0, how: 'failed' };
  /** Called after each end that ended something, as the operating system would tell a waiting parent. */
  private onEnded: (pid: number) => void = () => undefined;
  /** Called after each listing, as the system's processes change after a look at them. */
  private onListed: () => void = () => undefined;

  constructor(parentPid: number = 7000) {
    this.parentPid = parentPid;
  }

  /** A running process; `startedMs` is when it started, as a Windows listing says, and absent as in a `ps` one; `usage` its CPU time and age, none by default. */
  add(info: ProcessInfo, startedMs?: number, usage: ProcessUsage = {}): this {
    this.running.set(info.pid, info);
    this.usage.set(info.pid, usage);
    if (startedMs === undefined) {
      this.starts.delete(info.pid);
    } else {
      this.starts.set(info.pid, startedMs);
    }
    return this;
  }

  /** Ending `pid` fails with `error`, and it runs on. */
  failEnd(pid: number, error: string): this {
    this.endFailures.set(pid, error);
    return this;
  }

  /** An `ask` end of `pid` reports success but leaves it running, as a program that ignores SIGTERM. */
  linger(pid: number): this {
    this.lingering.add(pid);
    return this;
  }

  /** From now on an end takes one process only, as a POSIX signal does: what it started runs on under pid 1. */
  endOneOnly(): this {
    this.endsOne = true;
    return this;
  }

  /** `pid` ends by itself, as a command that finished: no end is recorded, and what it started runs on. */
  exit(pid: number): this {
    this.running.delete(pid);
    return this;
  }

  /** From now on the system will not list the processes one started. */
  hideChildren(): this {
    this.childrenHidden = true;
    return this;
  }

  /** From now on the system will not list a process's starters, for `why` (a lookup that timed out by default). */
  hideLineage(why: string = 'ps timed out after 20000 ms'): this {
    this.lineageFailure = why;
    return this;
  }

  /** From now on the system will not list its processes. */
  hideListing(): this {
    this.listingHidden = true;
    return this;
  }

  /** The next `count` looks at a process fail, as a lookup that timed out: `describe` gives undefined while it runs. */
  failLookups(count: number): this {
    this.failingLookups = count;
    return this;
  }

  /**
   * The next `count` lists of a process's starters go wrong, as a listing under load: `failed` gives undefined (a `ps`
   * that timed out), `short` the process alone (a listing that left its starters out).
   */
  failLineages(count: number, how: 'failed' | 'short'): this {
    this.badLineages = { count, how };
    return this;
  }

  /** From now on, feeding `command` gives `outcome`. */
  onFeed(command: string, outcome: FeedOutcome): this {
    this.feedOutcomes.set(command, outcome);
    return this;
  }

  /** Runs `listener` with each pid an end removes. */
  whenEnded(listener: (pid: number) => void): this {
    this.onEnded = listener;
    return this;
  }

  /** Runs `listener` after each listing, to change the table between a look and what follows it. */
  whenListed(listener: () => void): this {
    this.onListed = listener;
    return this;
  }

  alive(pid: number): boolean {
    return this.running.has(pid);
  }

  async describe(pid: number): Promise<ProcessInfo | undefined> {
    this.described.push(pid);
    if (this.failingLookups > 0) {
      this.failingLookups -= 1;
      return undefined;
    }
    return this.running.get(pid);
  }

  async children(pid: number): Promise<readonly ProcessInfo[] | undefined> {
    return this.childrenHidden ? undefined : this.childrenOf(pid);
  }

  async lineage(pid: number): Promise<readonly ProcessInfo[] | undefined> {
    const looked = await this.lineageLookup(pid);
    return looked.kind === 'listed' ? looked.lineage : undefined;
  }

  async lineageLookup(pid: number): Promise<LineageLookup> {
    this.lineages.push(pid);
    if (this.lineageFailure !== undefined) {
      return { kind: 'failed', why: this.lineageFailure };
    }
    if (this.badLineages.count > 0) {
      this.badLineages.count -= 1;
      const own = this.running.get(pid);
      return this.badLineages.how === 'failed' ? { kind: 'failed', why: 'ps timed out after 20000 ms' } : { kind: 'listed', lineage: own === undefined ? [] : [own] };
    }
    const chain: ProcessInfo[] = [];
    for (let info = this.running.get(pid); info !== undefined && !chain.includes(info); info = this.running.get(info.parentPid)) {
      chain.push(info);
    }
    return { kind: 'listed', lineage: chain };
  }

  async list(): Promise<readonly ListedProcess[] | undefined> {
    if (this.listingHidden) {
      return undefined;
    }
    const listed = [...this.running.values()].map((info) => {
      const startedMs = this.starts.get(info.pid);
      return { info, ...(startedMs === undefined ? {} : { startedMs }), ...this.usage.get(info.pid) };
    });
    this.onListed();
    return listed;
  }

  async end(pid: number, how: EndHow): Promise<EndOutcome> {
    this.ends.push({ pid, how });
    const failure = this.endFailures.get(pid);
    if (failure !== undefined) {
      return { kind: 'failed', error: failure };
    }
    if (!this.running.has(pid)) {
      return { kind: 'gone' };
    }
    if (how === 'ask' && this.lingering.has(pid)) {
      return { kind: 'ended' };
    }
    if (this.endsOne) {
      this.childrenOf(pid).forEach((child) => this.running.set(child.pid, { ...child, parentPid: 1 }));
    }
    for (const ended of this.endsOne ? [pid] : this.tree(pid)) {
      this.running.delete(ended);
      this.onEnded(ended);
    }
    return { kind: 'ended' };
  }

  async feed(request: FeedRequest): Promise<FeedOutcome> {
    this.fed.push(request);
    return this.feedOutcomes.get(request.command) ?? { kind: 'done' };
  }

  /** `pid` and every running process it started, directly or not. */
  private tree(pid: number): readonly number[] {
    return [pid, ...this.childrenOf(pid).flatMap((child) => this.tree(child.pid))];
  }

  private childrenOf(pid: number): readonly ProcessInfo[] {
    return [...this.running.values()].filter((info) => info.parentPid === pid && info.pid !== pid);
  }
}
