import type { GithubConfig } from '../config/types.ts';
import type { IssueDraft } from '../issues/host.ts';
import type { PostGate } from '../outside-text/post-gate.ts';
import { ISSUE_LATER_REF_PREFIX, isIssueRef, LOCAL_REF_PREFIX } from '../register/model.ts';
import type { Verdict } from '../register/policy.ts';
import type { ItemType } from '../register/events.ts';
import { issueLabels, priorityLabelOf, publicIssueText } from './migrate.ts';
import { offGitHubReason, type OffGitHubRule } from './off-github.ts';

/**
 * What `teamrig add` does about the new task's GitHub issue (T3132): open one with the public wording given, record
 * why the task stays local, record why its issue opens later (T5457), or nothing. While `github.issueAtAdd` names a
 * repository, an add must say one of the three (or point `--ref` at an issue it has), so no task starts without its
 * issue unless someone wrote why. Judged before the task is written, so a refused add writes nothing.
 */

/** What an add asked about its issue, from its flags, and the task's own type and priority for the labels. */
export interface AddIssueAsk {
  /** `--issue`: the issue's public title. */
  readonly title: string | undefined;
  /** `--issue-body`: the issue's public body. */
  readonly body: string | undefined;
  /** `--issue-repo`: the repository, one of `github.repos`. */
  readonly repo: string | undefined;
  /** `--local`: why the task gets no issue. */
  readonly local: string | undefined;
  /** `--issue-later`: why the task's issue opens later, by the holder of the role giving `issue migrate`. */
  readonly later: string | undefined;
  /** `--ref`: the task's own ref. */
  readonly ref: string | undefined;
  /** `--type`: the task's item type, which also picks its issue's label. */
  readonly type: ItemType | undefined;
  readonly priority: number;
  /** The task's owner, as a session id. */
  readonly owner: string;
  /** `--critical`. */
  readonly critical: boolean;
}

/**
 * No issue, a reason ref to write with the task (kept local, or its issue opening later), or the issue to open before
 * it is written, its ref pointing there, with what the writer is to weigh in its wording.
 */
export type AddIssuePlan =
  | { readonly kind: 'none' }
  | { readonly kind: 'local' | 'later'; readonly ref: string }
  | { readonly kind: 'open'; readonly draft: IssueDraft; readonly notes: readonly string[] };

/** The name a refusal gives the task, which has no id before it is written. */
const NEW_TASK = 'the new task';

/**
 * The plan for an add's issue under the team's GitHub settings, or why the add is refused: a task that must stay off
 * GitHub (off-github.ts) takes `--local`, never `--issue`.
 */
export function addIssuePlan(ask: AddIssueAsk, github: Pick<GithubConfig, 'repos' | 'issueAtAdd'>, gate: PostGate, offRule: OffGitHubRule): Verdict<AddIssuePlan> {
  const asksIssue = ask.title !== undefined || ask.body !== undefined || ask.repo !== undefined;
  if (ask.local !== undefined && ask.later !== undefined) {
    return { ok: false, error: '--local keeps the task off GitHub and --issue-later opens its issue later; give one' };
  }
  if (ask.local !== undefined) {
    return reasonPlan(LOCAL, ask.local, asksIssue, ask.ref);
  }
  if (ask.later !== undefined) {
    return reasonPlan(LATER, ask.later, asksIssue, ask.ref);
  }
  if (asksIssue) {
    return openPlan(ask, github, gate, offRule);
  }
  if (github.issueAtAdd !== undefined && !isIssueRef(ask.ref)) {
    return {
      ok: false,
      error:
        `github.issueAtAdd is ${github.issueAtAdd}: give the task's public issue with --issue <title> --issue-body <text>, ` +
        'why it stays local with --local <reason>, or why its issue opens later with --issue-later <reason>',
    };
  }
  return { ok: true, value: { kind: 'none' } };
}

/** A flag whose one-line reason is written as the task's ref after its prefix, in place of an issue. */
interface ReasonFlag {
  readonly kind: 'local' | 'later';
  readonly flag: string;
  readonly prefix: string;
  /** What the flag does, for the refusal of an issue given with it. */
  readonly does: string;
  /** What its reason says, for the refusal of an empty or multi-line one. */
  readonly says: string;
}

const LOCAL: ReasonFlag = { kind: 'local', flag: '--local', prefix: LOCAL_REF_PREFIX, does: 'keeps the task off GitHub', says: 'why the task gets no issue' };
const LATER: ReasonFlag = {
  kind: 'later',
  flag: '--issue-later',
  prefix: ISSUE_LATER_REF_PREFIX,
  does: "leaves the task's issue to the holder of the issue migrate role",
  says: "why the task's issue opens later",
};

function reasonPlan(reasonFlag: ReasonFlag, reason: string, asksIssue: boolean, ref: string | undefined): Verdict<AddIssuePlan> {
  const { kind, flag, prefix, does, says } = reasonFlag;
  if (asksIssue) {
    return { ok: false, error: `${flag} ${does}, so it takes no --issue, --issue-body or --issue-repo` };
  }
  if (ref !== undefined) {
    return { ok: false, error: `${flag} writes the task's ref as the reason; give ${flag} or --ref, not both` };
  }
  const shown = reason.trim();
  if (shown === '' || /[\r\n]/u.test(shown)) {
    return { ok: false, error: `${flag} is one line saying ${says}` };
  }
  return { ok: true, value: { kind, ref: `${prefix}${shown}` } };
}

function openPlan(ask: AddIssueAsk, github: Pick<GithubConfig, 'repos' | 'issueAtAdd'>, gate: PostGate, offRule: OffGitHubRule): Verdict<AddIssuePlan> {
  if (ask.title === undefined || ask.body === undefined) {
    return { ok: false, error: '--issue and --issue-body come together: the issue\'s public title and body' };
  }
  if (ask.ref !== undefined) {
    return { ok: false, error: '--issue points the task\'s ref at its new issue; give --issue or --ref, not both' };
  }
  const off = offGitHubReason({ owner: ask.owner, type: ask.type ?? null, critical: ask.critical, ref: null }, offRule);
  if (off !== undefined) {
    return { ok: false, error: `${NEW_TASK} gets no public issue: ${off}; add it with --local <reason>` };
  }
  const repo = issueRepoOf(ask.repo, github);
  if (!repo.ok) {
    return repo;
  }
  const text = publicIssueText(NEW_TASK, ask.title, ask.body, gate);
  if (!text.ok) {
    return text;
  }
  const labels = issueLabels(ask.type ?? 'task', priorityLabelOf(ask.priority));
  const { posts, notes } = text.value;
  return { ok: true, value: { kind: 'open', draft: { repo: repo.value, ...posts, labels }, notes } };
}

/** The repository a task's issue opens in: `--issue-repo`, else `github.issueAtAdd`, else the one repository of `github.repos`. */
export function issueRepoOf(asked: string | undefined, { repos, issueAtAdd }: Pick<GithubConfig, 'repos' | 'issueAtAdd'>): Verdict<string> {
  if (repos.length === 0) {
    return { ok: false, error: 'github.repos names no repository to open the issue in' };
  }
  if (asked !== undefined) {
    const repo = asked.trim().toLowerCase();
    return repos.includes(repo) ? { ok: true, value: repo } : { ok: false, error: `--issue-repo ${asked} is not one of github.repos (${repos.join(', ')})` };
  }
  if (issueAtAdd !== undefined) {
    return { ok: true, value: issueAtAdd };
  }
  const [only, ...more] = repos;
  if (only === undefined || more.length > 0) {
    return { ok: false, error: `--issue-repo names the repository: github.repos has ${repos.length} (${repos.join(', ')}) and github.issueAtAdd names none` };
  }
  return { ok: true, value: only };
}
