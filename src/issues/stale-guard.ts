import type {
  CloseReason,
  HostAssignee,
  HostComments,
  HostEnd,
  HostIssueId,
  HostJobLog,
  HostLabel,
  HostLinks,
  HostList,
  HostOpen,
  HostPulls,
  HostReach,
  HostThread,
  HostThreadRead,
  HostUse,
  HostWatch,
  IssueDraft,
  IssueHost,
  IssueTarget,
  LabelSpec,
  WatchMarks,
} from './host.ts';
import { targetText } from './host.ts';
import { markOf, staleCheck, textHash, type Seen, type ThreadMark } from './seen.ts';
import { seenRef } from './seen-store.ts';

/**
 * Why the gate stops a write: `stale` when the session never read the thread or someone changed it since (read it
 * again), `failed` when the thread could not be read to check (the host's trouble, so the same write may go later).
 */
export interface GateStop {
  readonly kind: 'stale' | 'failed';
  readonly reason: string;
}

/**
 * The stale-write gate (T3211, an owner order): an issue host whose every write on a thread first checks that the
 * thread is as this session last read it (`teamrig issue read`), so a session never writes over a comment, a push, a
 * review or an edit it has not seen. It reads each thread whole once per run, before its first write there, and
 * refuses that write and every later one on the thread, naming each change since the read, or that the session never
 * read it. Each write it lets through and the host takes moves the mark by what the write did (a comment one more, the
 * new body, the labels added), so the session's own writes never refuse its next one while anyone else's change does.
 * A write on no thread (opening an issue, making a label) and every read pass straight through.
 */
export class StaleGuardHost implements IssueHost {
  readonly name: string;
  private readonly inner: IssueHost;
  private readonly seen: ReadonlyMap<string, Seen>;
  private readonly now: number;
  private readonly checks = new Map<string, Promise<ThreadMark | GateStop>>();
  private readonly marks = new Map<string, ThreadMark>();

  /** `seen` is the session's marks by ref (SeenStore.marks); `now` the time a mark it keeps is dated. */
  constructor(inner: IssueHost, seen: ReadonlyMap<string, Seen>, now: number) {
    this.name = inner.name;
    this.inner = inner;
    this.seen = seen;
    this.now = now;
  }

  /**
   * Whether this run may write on `target`: undefined when the thread is as the session read it, else why not. Read
   * once per run; a command that writes elsewhere first (the register) asks before it, so a refusal writes nothing.
   */
  async check(target: IssueTarget): Promise<GateStop | undefined> {
    const checked = await this.checked(target);
    return 'reason' in checked ? checked : undefined;
  }

  /** The marks to keep for the session: each thread this run checked fresh, after its writes, dated now. */
  kept(): Seen[] {
    return [...this.marks].map(([ref, mark]) => ({ ref, at: this.now, mark }));
  }

  private checked(target: IssueTarget): Promise<ThreadMark | GateStop> {
    const ref = seenRef(target);
    const known = this.checks.get(ref);
    if (known !== undefined) {
      return known;
    }
    const check = this.firstCheck(target, ref);
    this.checks.set(ref, check);
    return check;
  }

  private async firstCheck(target: IssueTarget, ref: string): Promise<ThreadMark | GateStop> {
    const shown = targetText(target);
    const read = await this.inner.threadRead(target);
    if (read.kind === 'missing') {
      return { kind: 'failed', reason: `found no ${shown} to check it is as you read it` };
    }
    if (read.kind === 'failed') {
      return { kind: 'failed', reason: `could not read ${shown} to check it is as you read it: ${read.reason}` };
    }
    const now = markOf(read.read);
    const check = staleCheck(this.seen.get(ref), now);
    if (check.kind === 'unread') {
      return { kind: 'stale', reason: `this session has not read ${shown}: run teamrig issue read ${shown}, then write again` };
    }
    if (check.kind === 'changed') {
      return { kind: 'stale', reason: `${shown} changed since your read (${check.changes.join('; ')}): run teamrig issue read ${shown}, then write again` };
    }
    this.marks.set(ref, now);
    return now;
  }

  /** Runs `write` once the thread checks fresh, then moves its mark by `effect` when the host took it. */
  private async guarded(target: IssueTarget, write: () => Promise<HostEnd>, effect: (mark: ThreadMark) => ThreadMark): Promise<HostEnd> {
    const checked = await this.checked(target);
    if ('reason' in checked) {
      return { kind: 'failed', reason: checked.reason };
    }
    const end = await write();
    const ref = seenRef(target);
    const mark = this.marks.get(ref);
    if (end.kind === 'done' && mark !== undefined) {
      this.marks.set(ref, effect(mark));
    }
    return end;
  }

  comment(target: IssueTarget, body: string): Promise<HostEnd> {
    return this.guarded(target, () => this.inner.comment(target, body), (mark) => ({ ...mark, comments: mark.comments + 1 }));
  }

  editBody(target: IssueTarget, body: string): Promise<HostEnd> {
    return this.guarded(target, () => this.inner.editBody(target, body), (mark) => ({ ...mark, bodyHash: textHash(body) }));
  }

  close(target: IssueTarget, reason?: CloseReason, duplicateId?: number): Promise<HostEnd> {
    return this.guarded(target, () => this.inner.close(target, reason, duplicateId), (mark) => ({ ...mark, state: 'closed' }));
  }

  addLabels(target: IssueTarget, labels: readonly string[]): Promise<HostEnd> {
    return this.guarded(target, () => this.inner.addLabels(target, labels), (mark) => ({ ...mark, labels: added(mark.labels, labels) }));
  }

  removeLabel(target: IssueTarget, label: string): Promise<HostEnd> {
    return this.guarded(target, () => this.inner.removeLabel(target, label), (mark) => ({ ...mark, labels: taken(mark.labels, label) }));
  }

  assign(target: IssueTarget, logins: readonly string[]): Promise<HostEnd> {
    return this.guarded(target, () => this.inner.assign(target, logins), (mark) => ({ ...mark, assignees: added(mark.assignees, logins) }));
  }

  unassign(target: IssueTarget, login: string): Promise<HostEnd> {
    return this.guarded(target, () => this.inner.unassign(target, login), (mark) => ({ ...mark, assignees: taken(mark.assignees, login) }));
  }

  /** A link is no field of the mark, so it moves nothing; it still needs the thread fresh. */
  addSubIssue(parent: IssueTarget, childId: number): Promise<HostEnd> {
    return this.guarded(parent, () => this.inner.addSubIssue(parent, childId), (mark) => mark);
  }

  addBlockedBy(target: IssueTarget, blockerId: number): Promise<HostEnd> {
    return this.guarded(target, () => this.inner.addBlockedBy(target, blockerId), (mark) => mark);
  }

  reach(repo: string, use: HostUse): Promise<HostReach> {
    return this.inner.reach(repo, use);
  }

  list(repo: string, closedSince: string): Promise<HostList> {
    return this.inner.list(repo, closedSince);
  }

  pulls(repo: string, since: string | undefined): Promise<HostPulls> {
    return this.inner.pulls(repo, since);
  }

  jobLog(repo: string, jobId: number): Promise<HostJobLog> {
    return this.inner.jobLog(repo, jobId);
  }

  open(draft: IssueDraft): Promise<HostOpen> {
    return this.inner.open(draft);
  }

  issueId(target: IssueTarget): Promise<HostIssueId> {
    return this.inner.issueId(target);
  }

  thread(target: IssueTarget): Promise<HostThread> {
    return this.inner.thread(target);
  }

  threadRead(target: IssueTarget): Promise<HostThreadRead> {
    return this.inner.threadRead(target);
  }

  labelExists(repo: string, label: string): Promise<HostLabel> {
    return this.inner.labelExists(repo, label);
  }

  createLabel(repo: string, label: LabelSpec): Promise<HostEnd> {
    return this.inner.createLabel(repo, label);
  }

  links(repo: string): Promise<HostLinks> {
    return this.inner.links(repo);
  }

  assigneeExists(repo: string, login: string): Promise<HostAssignee> {
    return this.inner.assigneeExists(repo, login);
  }

  watch(repo: string, marks: WatchMarks): Promise<HostWatch> {
    return this.inner.watch(repo, marks);
  }

  newComments(target: IssueTarget, since: number): Promise<HostComments> {
    return this.inner.newComments(target, since);
  }
}

/** `names` added to the sorted `list`, each only when no name on it matches whatever the case (the host's matching). */
function added(list: readonly string[], names: readonly string[]): string[] {
  const out = [...list];
  for (const name of names) {
    if (!out.some((one) => one.toLowerCase() === name.toLowerCase())) {
      out.push(name);
    }
  }
  return out.sort();
}

function taken(list: readonly string[], name: string): string[] {
  return list.filter((one) => one.toLowerCase() !== name.toLowerCase());
}
