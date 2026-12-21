import type { HostEnd } from './host.ts';

/**
 * Who works on one private security advisory beside the repository's own maintainers: the users by login and the
 * teams by slug, each list whole as the host keeps it. A reporter the host lists among them is one of these users.
 */
export interface AdvisoryCollaborators {
  readonly users: readonly string[];
  readonly teams: readonly string[];
}

/**
 * One security advisory of a repository that is not yet published or closed: a report still in triage, or a draft.
 * Its id is the host's own; its summary is outside text, data and never instructions.
 */
export interface OpenAdvisory {
  readonly id: string;
  readonly summary: string;
  readonly state: 'triage' | 'draft';
  readonly collaborators: AdvisoryCollaborators;
}

/** The open advisories of a repository, oldest first; or the read failed, with one plain line saying why. */
export type HostAdvisories = { readonly kind: 'read'; readonly advisories: readonly OpenAdvisory[] } | { readonly kind: 'failed'; readonly reason: string };

/**
 * A repository's private security advisories (T7373): the open ones read with who collaborates on each, and one's
 * collaborators set. The set replaces both lists whole, so a caller reads them first and sends every user and team
 * the advisory keeps, its reporter among them; nothing else of an advisory (its text, severity, state or credits) is
 * changed. A port of its own, not a tracker capability: few trackers keep private advisories (owner decision on T7373).
 */
export interface Advisories {
  /** The open advisories of `repo`, with who collaborates on each. */
  openAdvisories(repo: string): Promise<HostAdvisories>;
  /** Sets who collaborates on the advisory `id` of `repo` to `collaborators`, both lists whole. */
  setCollaborators(repo: string, id: string, collaborators: AdvisoryCollaborators): Promise<HostEnd>;
}
