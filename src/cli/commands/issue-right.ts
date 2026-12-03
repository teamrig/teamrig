import { readAdminRole } from '../../issues/admin-store.ts';
import { targetText, type IssueTarget } from '../../issues/host.ts';
import { writeRight, type OwnedTask } from '../../issues/ownership.ts';
import { refOf } from '../../issues/ref.ts';
import type { PullAuthor } from '../../issues/thread-read.ts';
import { answererOf } from '../../sync/clock.ts';
import { ownBranchTask } from '../../sync/pull-news.ts';
import { ourLogins } from '../../sync/trust.ts';
import { readReplies } from '../replies-state.ts';
import type { CliRuntime } from '../runtime.ts';
import { adminStoreOf } from './issue-admin.ts';
import type { CheckedRepo } from './team-repo.ts';

/**
 * Whether the calling session may write on each thread an `issue` write names (T2705, issues/ownership.ts): read once
 * per command, after the stale-write gate's read of the thread, whose pull request author it reuses, so the check costs
 * no host call. The register, the reply clocks and the admin role are each read at most once, the role only when the
 * rest does not decide.
 */
export class ThreadRights {
  private readonly checked: CheckedRepo;
  private readonly runtime: CliRuntime;
  private tasks: Promise<readonly OwnedTask[]> | undefined;
  private answerers: Promise<ReadonlyMap<string, string>> | undefined;

  constructor(checked: CheckedRepo, runtime: CliRuntime) {
    this.checked = checked;
    this.runtime = runtime;
  }

  /** Why the caller may not write on `target`, undefined when it may; `author` is a pull request's, from its read. */
  async refusal(target: IssueTarget, author: PullAuthor | undefined): Promise<string | undefined> {
    const ref = refOf(target);
    const [tasks, answerers] = await Promise.all([this.taskList(), this.answererMap()]);
    const right = await writeRight({
      caller: this.checked.caller,
      shown: targetText(target),
      ref,
      tasks,
      answerer: answerers.get(ref.toLowerCase()),
      branchTask: author === undefined ? undefined : ownBranchTask(author, ourLogins(this.checked.config.github)),
      admin: () => readAdminRole(adminStoreOf(this.runtime, this.checked.team)),
    });
    return right.kind === 'refused' ? right.reason : undefined;
  }

  private taskList(): Promise<readonly OwnedTask[]> {
    this.tasks ??= this.checked.team.register.snapshot().then(({ state }) => [...state.tasks.values()]);
    return this.tasks;
  }

  /** The session owing each thread's reply, by its ref in lower case (a lead's `replies assign` hands it on). */
  private answererMap(): Promise<ReadonlyMap<string, string>> {
    this.answerers ??= readReplies(this.runtime.files, this.checked.team.paths).then((clocks) => new Map([...clocks.values()].map((clock) => [clock.ref.toLowerCase(), answererOf(clock)])));
    return this.answerers;
  }
}
