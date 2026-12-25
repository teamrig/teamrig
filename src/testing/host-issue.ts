import type { HostIssue } from '../issues/issue.ts';
import { outsideText } from '../outside-text/outside-text.ts';

/** The fields of an issue a connector holds as outside texts. */
type HeldFields = 'title' | 'body' | 'authorName';

/** An issue as a test gives it, what an outsider wrote plain. */
export type GivenIssue = Omit<HostIssue, HeldFields> & { readonly [Field in HeldFields]: string };

/** `given` as a connector hands it on: its title, body and author's name held. */
export function heldIssue(given: GivenIssue): HostIssue {
  return { ...given, title: outsideText(given.title), body: outsideText(given.body), authorName: outsideText(given.authorName) };
}

/** Open issue `number` of acme/web by its owner, with no labels, with any field overridden. */
export function testHostIssue(number: number, overrides: Partial<GivenIssue> = {}): HostIssue {
  return heldIssue({
    repo: 'acme/web',
    number,
    title: `Issue ${number}`,
    body: '',
    state: 'open',
    stateReason: '',
    labels: [],
    assignees: [],
    url: `https://github.com/acme/web/issues/${number}`,
    updatedAt: '2030-01-01T00:00:00Z',
    closedAt: undefined,
    lastEditedAt: undefined,
    authorAssociation: 'OWNER',
    author: 'maintainer',
    authorName: '',
    authorKind: 'User',
    labelEvents: [],
    renamedAt: undefined,
    createdAt: undefined,
    comments: [],
    linkedPulls: 0,
    ruled: undefined,
    ...overrides,
  });
}
