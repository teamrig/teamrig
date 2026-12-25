import { outsideText, type HostIssue, type HostList, type IssueState, type ScopeRequest } from '../../plugin-api/index.ts';
import type { ImportListSubject, ImportListWorld, Listing } from './import-list.ts';

/** The ways a reference tracker's list can be told to lie, each one a mistake a real adapter could make. */
export const LIST_LIES = ['dropsLabels', 'staleState', 'keepsOldClosed', 'onePage', 'twice', 'missingAsEmpty', 'dropsHeld'] as const;
export type ListLie = (typeof LIST_LIES)[number];

/** How a reference tracker's list departs from an honest one. */
export interface ListOptions {
  /**
   * dropsLabels: lists no label. staleState: lists every issue as open. keepsOldClosed: lists issues closed before the
   * day asked. onePage: reads the first page alone and says nothing of the rest. twice: starts each page with the last
   * issue of the page before. missingAsEmpty: lists nothing for a place it does not hold. dropsHeld: leaves out the
   * held issues a scope keeps.
   */
  readonly lies?: readonly ListLie[];
}

interface HeldIssue {
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: IssueState;
  readonly labels: readonly string[];
  readonly assignees: readonly string[];
  readonly closedOn: string | undefined;
}

const REPO = 'acme/app';
/** Small, so a case passes a page with a dozen issues and every other case fits in one. */
const PAGE_SIZE = 5;

function lowerSet(values: readonly string[]): ReadonlySet<string> {
  return new Set(values.map((value) => value.toLowerCase()));
}

/** Whether `issue` is in `request`'s scope; a lying tracker may forget the held issues. */
function inScope(issue: HeldIssue, request: ScopeRequest, keepsHeld: boolean): boolean {
  if (request.scope.all || (keepsHeld && request.held.includes(issue.number))) {
    return true;
  }
  const labels = lowerSet(request.scope.labels);
  const people = lowerSet(request.people);
  return issue.labels.some((label) => labels.has(label.toLowerCase())) || (request.scope.assigned === 'team' && issue.assignees.some((person) => people.has(person.toLowerCase())));
}

function hostIssue(issue: HeldIssue, lies: ReadonlySet<ListLie>): HostIssue {
  const closed = issue.state === 'closed' && !lies.has('staleState');
  return {
    repo: REPO,
    number: issue.number,
    title: outsideText(issue.title),
    body: outsideText(issue.body),
    state: closed ? 'closed' : 'open',
    stateReason: closed ? 'COMPLETED' : '',
    labels: lies.has('dropsLabels') ? [] : [...issue.labels],
    assignees: [...issue.assignees],
    url: `https://tracker.example/${REPO}/issues/${String(issue.number)}`,
    updatedAt: undefined,
    closedAt: closed && issue.closedOn !== undefined ? `${issue.closedOn}T12:00:00Z` : undefined,
    lastEditedAt: undefined,
    authorAssociation: '',
    author: '',
    authorName: outsideText(''),
    authorKind: '',
    labelEvents: [],
    renamedAt: undefined,
    createdAt: undefined,
    comments: [],
    linkedPulls: 0,
    ruled: undefined,
  };
}

/** `issues` read page by page, as a tracker reads them; a lying one stops after the first or repeats an edge. */
function paged(issues: readonly HeldIssue[], lies: ReadonlySet<ListLie>): readonly HeldIssue[] {
  const read: HeldIssue[] = [];
  for (let start = 0; start < issues.length; start += PAGE_SIZE) {
    const page = issues.slice(start, start + PAGE_SIZE);
    const before = issues[start - 1];
    read.push(...(lies.has('twice') && before !== undefined ? [before, ...page] : page));
    if (lies.has('onePage')) {
      break;
    }
  }
  return read;
}

/**
 * A tracker's list held in memory, doing what the contract asks: what the kit's own spec runs the cases against. Its
 * lies make it wrong one way at a time, so a spec can show which case catches which.
 */
export function referenceList(options: ListOptions = {}): ImportListSubject {
  const lies = new Set(options.lies ?? []);
  const issues: HeldIssue[] = [];

  const list = (repo: string, closedSince: string, request?: ScopeRequest): Promise<HostList> => {
    if (repo !== REPO) {
      return Promise.resolve(lies.has('missingAsEmpty') ? { kind: 'listed', issues: [], notes: [] } : { kind: 'failed', reason: `no place ${repo}` });
    }
    const wanted = issues
      .filter((issue) => issue.state === 'open' || lies.has('keepsOldClosed') || (issue.closedOn ?? '') >= closedSince)
      .filter((issue) => request === undefined || inScope(issue, request, !lies.has('dropsHeld')));
    return Promise.resolve({ kind: 'listed', issues: paged(wanted, lies).map((issue) => hostIssue(issue, lies)), notes: [] });
  };

  const world: ImportListWorld = {
    repo: REPO,
    pageSize: PAGE_SIZE,
    file: (listing: Listing) => {
      const number = issues.length + 1;
      issues.push({
        number,
        title: listing.title,
        body: listing.body,
        state: listing.state ?? 'open',
        labels: listing.labels ?? [],
        assignees: listing.assignees ?? [],
        closedOn: listing.closedOn,
      });
      return { repo: REPO, number };
    },
  };
  return { port: { list }, world };
}

/** A liar that makes every mistake of the list at once. */
export function yesList(): ImportListSubject {
  return referenceList({ lies: LIST_LIES });
}

/** A liar that claims the list and can do none of it: it lists nothing, for any place. */
export function nothingList(): ImportListSubject {
  return {
    world: referenceList().world,
    port: { list: () => Promise.resolve({ kind: 'listed', issues: [], notes: [] }) },
  };
}
