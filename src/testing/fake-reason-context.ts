import type { PrAuthor, ReasonContext, StepRun } from '../budget/reason.ts';

/** A `ReasonContext` over fixed facts: the register, the GitHub sync and the queue ledger a spec names. */
export class FakeReasonContext implements ReasonContext {
  private readonly authors: ReadonlyMap<number, PrAuthor>;
  private readonly dropped: ReadonlySet<string>;
  private readonly failed: readonly StepRun[];
  private readonly waits: ReadonlySet<string>;

  constructor(facts: {
    readonly authors?: ReadonlyMap<number, PrAuthor>;
    readonly dropped?: readonly string[];
    readonly failed?: readonly StepRun[];
    readonly waiting?: readonly string[];
  } = {}) {
    this.authors = facts.authors ?? new Map();
    this.dropped = new Set(facts.dropped);
    this.failed = facts.failed ?? [];
    this.waits = new Set(facts.waiting);
  }

  prAuthor(pr: number): PrAuthor | undefined {
    return this.authors.get(pr);
  }

  approvalDropped(task: string): boolean {
    return this.dropped.has(task);
  }

  failedBefore(step: StepRun): boolean {
    return this.failed.some((failed) => failed.what === step.what && failed.task === step.task);
  }

  waiting(task: string): boolean {
    return this.waits.has(task);
  }
}
