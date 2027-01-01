import type { AdvisoryCollaborators, Advisories, AdvisorySight, HostAdvisories, OpenAdvisory } from '../issues/advisories.ts';
import type { HostEnd } from '../issues/host.ts';

/** One collaborators set a FakeAdvisories took. */
export interface AdvisoryCall {
  readonly repo: string;
  readonly id: string;
  readonly collaborators: AdvisoryCollaborators;
}

/**
 * Private security advisories in memory (T7373): a read gives the open ones a test gave the repository (holds), oldest
 * first; a collaborators set is recorded, ends done unless a test made it fail, and a done one replaces both held
 * lists whole, as GitHub's PATCH does. An accept (T7616) is recorded too, and a done one turns the held report into a
 * draft. Repositories are matched case aside, as GitHub's are.
 */
export class FakeAdvisories implements Advisories {
  readonly calls: AdvisoryCall[] = [];
  /** Each accept taken, as `<repo> <id>`. */
  readonly accepts: string[] = [];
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

  /** Visible in its held state while `repo` holds the advisory `id`, else hidden, as GitHub answers Not Found for both. */
  advisorySight(repo: string, id: string): Promise<AdvisorySight> {
    if (this.readFailure !== undefined) {
      return Promise.resolve({ kind: 'failed', reason: this.readFailure });
    }
    const advisory = this.of(repo, id);
    return Promise.resolve(advisory === undefined ? { kind: 'hidden' } : { kind: 'visible', state: advisory.state });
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

  /** From now on, `repo` no longer shows the advisory `id`, as when the token lost its read. */
  hides(repo: string, id: string): this {
    const key = repo.toLowerCase();
    this.held.set(key, (this.held.get(key) ?? []).filter((advisory) => advisory.id !== id));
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
