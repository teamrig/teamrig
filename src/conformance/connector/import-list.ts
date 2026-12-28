import assert from 'node:assert/strict';
import { sameText, type HostIssue, type HostList, type IssueTarget, type ScopeRequest, type Tracker } from '../../plugin-api/index.ts';
import { defineContract, type Contract, type ContractCase, type Subject } from '../contract.ts';
import { nothingList, yesList } from './import-list-reference.ts';
import type { Filing } from './reads.ts';

type Awaitable<T> = T | Promise<T>;

/** The part of a tracker this contract holds: the list the issue import reads a place by (`issue sync`). */
export type ImportListPort = Pick<Tracker, 'list'>;

/** An issue as a person files it, and, for a closed one, the UTC day it closed on (`YYYY-MM-DD`). */
export interface Listing extends Filing {
  readonly closedOn?: string;
}

/**
 * What a tracker's list sees, as a case scripts it: the tracker itself, faked (GitHub's GraphQL pages, Jira's search
 * pages). A case files its issues here, past the port, and holds the port's list to what it filed.
 */
export interface ImportListWorld {
  /** The place the cases file their issues in, as the port names it (`owner/name`, Jira `<site>/<project key>`). */
  readonly repo: string;
  /** How many issues one page of the tracker's list read holds, so a case can file past a page. */
  readonly pageSize: number;
  /** Files an issue on the tracker by hand, as a person does, and answers where it is. */
  readonly file: (issue: Listing) => Awaitable<IssueTarget>;
}

export type ImportListSubject = Subject<ImportListPort, ImportListWorld>;
export type ImportListCase = ContractCase<ImportListPort, ImportListWorld, 'connector'>;

const LABEL = 'bug';
const PERSON = 'ana';
/** The day the cases list closed issues since: an issue closed on it is listed, one closed before it is not. */
const SINCE = '2026-11-01';

/** The issues a list gave, or the case fails with why it did not answer listed. */
function listed(answer: HostList, what: string): Extract<HostList, { kind: 'listed' }> {
  if (answer.kind !== 'listed') {
    assert.fail(`${what} answered failed: ${answer.reason}`);
  }
  return answer;
}

/** The listed issue at `target`, or undefined when the list left it out. */
function at(issues: readonly HostIssue[], target: IssueTarget): HostIssue | undefined {
  return issues.find((issue) => issue.number === target.number);
}

/** The numbers of `issues`, sorted, as the cases compare them: a tracker lists in its own order. */
function numbers(issues: readonly { readonly number: number }[]): readonly number[] {
  return issues.map((issue) => issue.number).sort((a, b) => a - b);
}

const LISTS_OPEN_ISSUES: ImportListCase = {
  id: 'import-list.lists-open-issues',
  title: 'lists an open issue as the tracker holds it: its title, body, state, labels and assignees',
  features: ['tracker.issue-import'],
  run: async ({ port, world }) => {
    const target = await world.file({ title: 'Crash on start', body: 'It stops at once.', labels: [LABEL], assignees: [PERSON] });
    const issue = at(listed(await port.list(world.repo, SINCE), 'the list').issues, target);
    assert.ok(issue !== undefined, `the list left out the open issue ${String(target.number)}`);
    assert.deepEqual(
      { titled: sameText(issue.title, 'Crash on start'), bodied: sameText(issue.body, 'It stops at once.'), state: issue.state, labels: [...issue.labels], assignees: [...issue.assignees] },
      { titled: true, bodied: true, state: 'open', labels: [LABEL], assignees: [PERSON] },
    );
  },
};

const LISTS_LATELY_CLOSED: ImportListCase = {
  id: 'import-list.lists-lately-closed',
  title: `lists the issues closed on or after the day it is given, as closed, and leaves out those closed before it`,
  features: ['tracker.issue-import'],
  run: async ({ port, world }) => {
    const late = await world.file({ title: 'Fixed lately', body: 'Closed mid-month.', state: 'closed', closedOn: '2026-11-15' });
    const onTheDay = await world.file({ title: 'Fixed on the day', body: 'Closed on the first.', state: 'closed', closedOn: SINCE });
    const old = await world.file({ title: 'Fixed long ago', body: 'Closed last month.', state: 'closed', closedOn: '2026-10-20' });
    const { issues } = listed(await port.list(world.repo, SINCE), 'the list');
    const filed = issues.filter((issue) => [late, onTheDay, old].some((target) => target.number === issue.number));
    assert.deepEqual(
      filed.map((issue) => ({ number: issue.number, state: issue.state })).sort((a, b) => a.number - b.number),
      [late, onTheDay].map((target) => ({ number: target.number, state: 'closed' })).sort((a, b) => a.number - b.number),
    );
  },
};

const LISTS_EVERY_PAGE: ImportListCase = {
  id: 'import-list.lists-every-page',
  title: 'lists every open issue past one page of the tracker, each once, and says the read was whole',
  features: ['tracker.issue-import'],
  run: async ({ port, world }) => {
    const filed: IssueTarget[] = [];
    for (let count = 1; count <= 2 * world.pageSize + 1; count += 1) {
      filed.push(await world.file({ title: `Idea ${String(count)}`, body: 'One more.' }));
    }
    const answer = listed(await port.list(world.repo, SINCE), 'a list past one page');
    assert.deepEqual({ numbers: numbers(answer.issues), cut: answer.cut ?? false }, { numbers: numbers(filed), cut: false });
  },
};

const MISSING_PLACE_FAILS: ImportListCase = {
  id: 'import-list.missing-place-fails',
  title: 'answers failed for a place the tracker does not hold, never an empty list',
  features: ['tracker.issue-import'],
  run: async ({ port, world }) => {
    await world.file({ title: 'Crash on start', body: 'It stops at once.' });
    assert.equal((await port.list(`${world.repo}-gone`, SINCE)).kind, 'failed');
  },
};

const SCOPE_KEEPS_HELD_AND_IN_SCOPE: ImportListCase = {
  id: 'import-list.scope-keeps-held-and-in-scope',
  title: 'with a scope, lists the issues carrying its label, those assigned to its people, and those the register holds',
  features: ['tracker.issue-import'],
  run: async ({ port, world }) => {
    const labelled = await world.file({ title: 'Labelled', body: 'In scope by its label.', labels: ['teamrig'] });
    const assigned = await world.file({ title: 'Assigned', body: 'In scope by its assignee.', assignees: [PERSON] });
    const held = await world.file({ title: 'Held', body: 'Neither, but imported already.' });
    await world.file({ title: 'Outside', body: 'Out of scope: a tracker may list it or not.' });
    const request: ScopeRequest = { scope: { all: false, assigned: 'team', labels: ['teamrig'] }, people: [PERSON], held: [held.number] };
    const { issues } = listed(await port.list(world.repo, SINCE, request), 'a scoped list');
    const wanted = [labelled, assigned, held];
    assert.deepEqual(numbers(issues.filter((issue) => wanted.some((target) => target.number === issue.number))), numbers(wanted));
  },
};

/**
 * What every tracker's list must give the issue import, whatever tool holds the issues. The missing place is its
 * negative test: a tracker that answers an empty list where it read nothing tells the import the place has no issue.
 * Listing more than a scope asks is allowed, since the core checks each issue against the scope again.
 */
export const IMPORT_LIST_CONTRACT: Contract<ImportListPort, ImportListWorld, 'connector'> = defineContract({
  port: 'import-list',
  side: 'connector',
  cases: [LISTS_OPEN_ISSUES, LISTS_LATELY_CLOSED, LISTS_EVERY_PAGE, MISSING_PLACE_FAILS, SCOPE_KEEPS_HELD_AND_IN_SCOPE],
  liars: [nothingList, yesList],
});
