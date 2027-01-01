import type { OutsideText } from '../outside-text/outside-text.ts';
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
 * Its id is the host's own; its summary is a reporter's text, held as every outside text is.
 */
export interface OpenAdvisory {
  readonly id: string;
  readonly summary: OutsideText;
  readonly state: 'triage' | 'draft';
  readonly collaborators: AdvisoryCollaborators;
}

/** The open advisories of a repository, oldest first; or the read failed, with one plain line saying why. */
export type HostAdvisories = { readonly kind: 'read'; readonly advisories: readonly OpenAdvisory[] } | { readonly kind: 'failed'; readonly reason: string };

/**
 * Whether one advisory reads for the caller (T7083): visible in the state the host gives it, hidden when the host says
 * it is not there for the caller, or the read failed. The host lists only the advisories a caller may see, with no
 * refusal, so a known private advisory turning hidden is how a token that lost its read is told from a quiet one.
 */
export type AdvisorySight = { readonly kind: 'visible'; readonly state: string } | { readonly kind: 'hidden' } | { readonly kind: 'failed'; readonly reason: string };

/**
 * A repository's private security advisories (T7373): the open ones read with who collaborates on each, one's
 * collaborators set, and a report in triage accepted as a draft (T7616). The set replaces both lists whole, so a caller
 * reads them first and sends every user and team the advisory keeps, its reporter among them; the accept changes the
 * state alone, from triage to draft, and nothing else of an advisory (its text, severity or credits) is changed. A port
 * of its own, not a tracker capability: few trackers keep private advisories (owner decision on T7373).
 */
export interface Advisories {
  /** The open advisories of `repo`, with who collaborates on each. */
  openAdvisories(repo: string): Promise<HostAdvisories>;
  /** Whether the advisory `id` of `repo` reads for the caller, and in which state. */
  advisorySight(repo: string, id: string): Promise<AdvisorySight>;
  /** Sets who collaborates on the advisory `id` of `repo` to `collaborators`, both lists whole. */
  setCollaborators(repo: string, id: string, collaborators: AdvisoryCollaborators): Promise<HostEnd>;
  /** Accepts the report `id` of `repo`, still in triage, as a draft advisory: still private, now the maintainers' to fix and publish. */
  acceptReport(repo: string, id: string): Promise<HostEnd>;
}
