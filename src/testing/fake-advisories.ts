import type { AdvisoryCollaborators, AdvisoryComment, AdvisoryCommentRead, Advisories, AdvisoryThread, AnswerEnd, HostAdvisories, OpenAdvisory } from '../issues/advisories.ts';
import type { HostEnd } from '../issues/host.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { openPostText, type PostText } from '../outside-text/post-text.ts';

/** One collaborators set a FakeAdvisories took. */
export interface AdvisoryCall {
  readonly repo: string;
  readonly id: string;
  readonly collaborators: AdvisoryCollaborators;
}

function threadKey(repo: string, id: string): string {
  return `${repo.toLowerCase()} ${id}`;
}

/**
 * Private security advisories in memory (T7373): a read gives the open ones a test gave the repository (holds), oldest
 * first; a collaborators set is recorded, ends done unless a test made it fail, and a done one replaces both held
 * lists whole, as GitHub's PATCH does. An accept (T7616) is recorded too, and a done one turns the held report into a
 * draft. An answer (T8118) is recorded, and a posted one joins the advisory's thread, numbered from 1. Repositories are
 * matched case aside, as GitHub's are.
 */
export class FakeAdvisories implements Advisories {
  readonly calls: AdvisoryCall[] = [];
  /** Each accept taken, as `<repo> <id>`. */
  readonly accepts: string[] = [];
  /** The text of each answer asked to be posted, posted or not. */
  readonly answers: string[] = [];
  private readonly threads = new Map<string, AdvisoryComment[]>();
  private threadFailure: string | undefined;
  private answerFailure: Exclude<AnswerEnd, { kind: 'posted' }> | undefined;
  private keptAs: ((text: string) => string) | undefined;
  private readonly held = new Map<string, OpenAdvisory[]>();
  private readFailure: string | undefined;
  private editEnd: HostEnd = { kind: 'done' };
  private acceptEnd: HostEnd = { kind: 'done' };

  openAdvisories(repo: string): Promise<HostAdvisories> {
    if (this.readFailure !== undefined) {
      return Promise.resolve({ kind: 'failed', reason: this.readFailure });
    }
    return Promise.resolve({ kind: 'read', advisories: [...(this.held.get(repo.toLowerCase()) ?? [])] });
  }

  setCollaborators(repo: string, id: string, collaborators: AdvisoryCollaborators): Promise<HostEnd> {
    this.calls.push({ repo, id, collaborators });
    const key = repo.toLowerCase();
    const held = this.held.get(key);
    if (this.editEnd.kind === 'done' && held !== undefined) {
      this.held.set(key, held.map((advisory) => (advisory.id === id ? { ...advisory, collaborators } : advisory)));
    }
    return Promise.resolve(this.editEnd);
  }

  acceptReport(repo: string, id: string): Promise<HostEnd> {
    this.accepts.push(`${repo} ${id}`);
    const key = repo.toLowerCase();
    const held = this.held.get(key);
    if (this.acceptEnd.kind === 'done' && held !== undefined) {
      this.held.set(key, held.map((advisory) => (advisory.id === id ? { ...advisory, state: 'draft' } : advisory)));
    }
    return Promise.resolve(this.acceptEnd);
  }

  readThread(repo: string, id: string): Promise<AdvisoryThread> {
    return Promise.resolve(this.threadFailure === undefined ? { kind: 'read', comments: this.threadOf(repo, id) } : { kind: 'failed', reason: this.threadFailure });
  }

  readAnswer(repo: string, id: string, commentId: number): Promise<AdvisoryCommentRead> {
    const comment = this.threadOf(repo, id).find((held) => held.id === commentId);
    return Promise.resolve(comment === undefined ? { kind: 'failed', reason: `no comment ${String(commentId)} on ${id}` } : { kind: 'read', comment });
  }

  postAnswer(repo: string, id: string, post: PostText): Promise<AnswerEnd> {
    const text = openPostText(post);
    this.answers.push(text);
    if (this.answerFailure !== undefined) {
      return Promise.resolve(this.answerFailure);
    }
    const commentId = this.threadOf(repo, id).length + 1;
    this.holdsComment(repo, id, { id: commentId, body: outsideText(this.keptAs === undefined ? text : this.keptAs(text)) });
    return Promise.resolve({ kind: 'posted', commentId });
  }

  /** The private thread of the advisory `id` of `repo` as the fake holds it now. */
  threadOf(repo: string, id: string): readonly AdvisoryComment[] {
    return this.threads.get(threadKey(repo, id)) ?? [];
  }

  /** From now on, the thread of the advisory `id` of `repo` holds `comment`, after any it held. */
  holdsComment(repo: string, id: string, comment: AdvisoryComment): this {
    this.threads.set(threadKey(repo, id), [...this.threadOf(repo, id), comment]);
    return this;
  }

  /** From now on, reading a thread fails for `reason`. */
  failsThread(reason: string): this {
    this.threadFailure = reason;
    return this;
  }

  /** From now on, an answer ends as `end` says and joins no thread. */
  failsAnswer(end: Exclude<AnswerEnd, { kind: 'posted' }>): this {
    this.answerFailure = end;
    return this;
  }

  /** From now on, a posted answer is kept as `change` makes it, as a host that rewrites a comment would. */
  keepsAnswersAs(change: (text: string) => string): this {
    this.keptAs = change;
    return this;
  }

  /** From now on, `repo` holds the open advisory `advisory`, after any it held. */
  holds(repo: string, advisory: OpenAdvisory): this {
    const key = repo.toLowerCase();
    this.held.set(key, [...(this.held.get(key) ?? []), advisory]);
    return this;
  }

  /** The open advisory `id` of `repo` as the fake holds it now, after any set it took. */
  of(repo: string, id: string): OpenAdvisory | undefined {
    return this.held.get(repo.toLowerCase())?.find((advisory) => advisory.id === id);
  }

  /** From now on, reading the open advisories fails for `reason`. */
  failsRead(reason: string): this {
    this.readFailure = reason;
    return this;
  }

  /** From now on, a collaborators set fails for `reason`. */
  failsEdit(reason: string): this {
    this.editEnd = { kind: 'failed', reason };
    return this;
  }

  /** From now on, an accept fails for `reason`. */
  failsAccept(reason: string): this {
    this.acceptEnd = { kind: 'failed', reason };
    return this;
  }
}
