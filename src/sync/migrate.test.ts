import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { outsideText } from '../outside-text/outside-text.ts';
import type { PostGate } from '../outside-text/post-gate.ts';
import { postSays } from '../outside-text/post-text.ts';
import type { Task } from '../register/fold.ts';
import { writtenDraft } from '../testing/fake-issue-host.ts';
import { openPostGate, postOf } from '../testing/open-post-gate.ts';
import { testTask } from '../testing/task.ts';
import { MAX_TITLE, countsLine, parseMigrateRows, planMigration, previewMarkdown, rowLabels, taskIssueRow, type IssueRow, type MigrateRow, type RefJudge } from './migrate.ts';
import type { OffGitHubRule } from './off-github.ts';

const REPO = 'acme/tool';

function issueLine(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ id: 'T1', decision: 'issue', repo: REPO, type: 'task', priority: 'p2', title: 'Add a health check', body: 'Why and what.', ...overrides });
}

function localLine(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ id: 'T2', decision: 'local', reason: 'Names a private host.', ...overrides });
}

function parsed(text: string, gate: PostGate = openPostGate()): MigrateRow[] {
  const result = parseMigrateRows(text, gate);
  assert.ok(result.ok, result.ok ? '' : result.error);
  return result.value;
}

function refused(text: string, gate: PostGate = openPostGate()): string {
  const result = parseMigrateRows(text, gate);
  assert.equal(result.ok, false);
  return result.ok ? '' : result.error;
}

function issueRow(overrides: Partial<Omit<IssueRow, 'posts'>> = {}): IssueRow {
  const row: Omit<IssueRow, 'posts'> = { decision: 'issue', id: 'T1', repo: REPO, type: 'task', priority: 'p2', title: 'Add a health check', body: 'Why and what.', notes: [], ...overrides };
  return { ...row, posts: { title: postOf(row.title, 'issue'), body: postOf(row.body, 'issue') } };
}

function tasksOf(...tasks: Task[]): Map<string, Task> {
  return new Map(tasks.map((task) => [task.id, task]));
}

const allow: RefJudge = () => undefined;
/** The team's security reviewer and critical owners (off-github.ts). */
const OFF_RULE: OffGitHubRule = { securityReviewer: 'security', criticalOwners: [] };

describe('parseMigrateRows', () => {
  it('reads an issue row and a local row, skipping blank lines and trimming text', () => {
    const rows = parsed(`${issueLine({ repo: ' Acme/Tool ', title: '  Add a health check ', body: ' Why and what. \n' })}\r\n\r\n${localLine({ reason: ' Names a private host. ' })}\n`);
    assert.deepEqual(rows, [issueRow(), { decision: 'local', id: 'T2', reason: 'Names a private host.' }]);
    const [row] = rows;
    assert.ok(row?.decision === 'issue');
    assert.ok(postSays(row.posts.title, outsideText('Add a health check')));
    assert.ok(postSays(row.posts.body, outsideText('Why and what.')));
  });

  it('refuses a line that is not JSON, or not an object, naming the line', () => {
    assert.equal(refused(`\n{not json`), 'line 2: not JSON');
    assert.equal(refused('[1]'), 'line 1: not an object');
  });

  it('refuses an id that is not a task id', () => {
    assert.equal(refused(issueLine({ id: '12' })), 'line 1: id is not a task id such as T12');
    assert.equal(refused(issueLine({ id: 12 })), 'line 1: id is not a task id such as T12');
  });

  it('refuses a decision other than issue or local', () => {
    assert.equal(refused(issueLine({ decision: 'later' })), 'line 1: T1: decision is neither "issue" nor "local"');
  });

  it('refuses an unknown key, such as a status, and a missing one', () => {
    assert.equal(refused(issueLine({ status: 'open' })), 'line 1: T1: unknown key status');
    assert.equal(refused(JSON.stringify({ id: 'T1', decision: 'issue', repo: REPO, type: 'task', priority: 'p2', title: 'x' })), 'line 1: T1: no body');
    assert.equal(refused(localLine({ repo: REPO })), 'line 1: T2: unknown key repo');
    assert.equal(refused(JSON.stringify({ id: 'T2', decision: 'local' })), 'line 1: T2: no reason');
  });

  it('refuses an empty reason', () => {
    assert.equal(refused(localLine({ reason: '  ' })), 'line 1: T2: reason is empty');
    assert.equal(refused(localLine({ reason: 3 })), 'line 1: T2: reason is empty');
  });

  it('refuses a repo, title or body that is not text', () => {
    assert.equal(refused(issueLine({ repo: 1 })), 'line 1: T1: repo, title and body are text');
    assert.equal(refused(issueLine({ body: null })), 'line 1: T1: repo, title and body are text');
  });

  it('refuses a type other than bug or task, and a priority outside p1 to p3', () => {
    assert.equal(refused(issueLine({ type: 'idea' })), 'line 1: T1: type is not one of bug, task, design');
    assert.equal(refused(issueLine({ priority: 'p4' })), 'line 1: T1: priority is not one of p1, p2, p3');
  });

  it('refuses an empty, multi-line or over-long title, and an empty body', () => {
    const titleError = `line 1: T1: the title is one line of 1 to ${MAX_TITLE} characters`;
    assert.equal(refused(issueLine({ title: ' ' })), titleError);
    assert.equal(refused(issueLine({ title: 'one\ntwo' })), titleError);
    assert.equal(refused(issueLine({ title: 'x'.repeat(MAX_TITLE + 1) })), titleError);
    assert.equal(parsed(issueLine({ title: 'x'.repeat(MAX_TITLE) })).length, 1);
    assert.equal(refused(issueLine({ body: '\n ' })), 'line 1: T1: the body is empty');
  });

  it('refuses a task named twice', () => {
    assert.equal(refused(`${issueLine()}\n${localLine({ id: 'T1' })}`), 'line 2: T1 has a row already');
  });

  it("refuses a title or body holding a secret's shape, never echoing it", () => {
    const gate = openPostGate({ secretPatterns: ['tok_[a-z0-9]{8}'] });
    const secret = ['tok', 'abcd1234'].join('_');
    const error = refused(issueLine({ body: `Use ${secret} here.` }), gate);
    assert.match(error, /^line 1: T1's body looks like it holds a secret/u);
    assert.doesNotMatch(error, new RegExp(secret, 'u'));
    assert.match(refused(issueLine({ title: `Key ${secret}` }), gate), /^line 1: T1's title looks like it holds a secret/u);
  });

  it('refuses a title or body naming a task id, alone or after a team, so no posted issue shows one', () => {
    const error = (part: string, named: string): string => `line 1: T1's ${part} names the task id ${named}: a task id is the team's own, so nothing posted shows one (name issues by #number)`;
    assert.equal(refused(issueLine({ title: 'Follow-up to T12' })), error('title', 'T12'));
    assert.equal(refused(issueLine({ body: 'Waits on `bravo/T3` first.' })), error('body', 'T3'));
    assert.equal(refused(issueLine({ body: 'Needs T7.\nThen T8.' })), error('body', 'T7'));
  });

  it('gives a row the notes on its title, then on its body, and hands them on with the issue it opens', () => {
    const rows = parsed(issueLine({ title: 'Show who the lead is', body: 'The security reviewer reads it.' }));
    const [create, ...more] = planMigration(rows, tasksOf(testTask()), [REPO], allow, OFF_RULE).creates;
    assert.deepEqual(more, []);
    assert.equal(create?.notes.length, 2);
    assert.match(create.notes[0] ?? '', /^T1's title names "the lead"/u);
    assert.match(create.notes[1] ?? '', /^T1's body names "security reviewer"/u);
  });

  it('refuses a title or body holding private data, naming its shape but never the text', () => {
    /** Built at runtime so no private-shaped literal sits in the source. */
    const mail = ['dana', '@', 'acme.io'].join('');
    const error = refused(issueLine({ body: `Ask ${mail} first.` }));
    assert.equal(error, "line 1: T1's body holds private data (e-mail address): take it out, as a post may be read by anyone");
    assert.ok(!error.includes(mail));
  });

  it('takes a body linking issues by #number and words merely holding a T and digits', () => {
    const body = 'Follows #12; the UTF8 path and the T-shaped layout stay; `set <id> --waits task:<team>/<id>`.';
    assert.equal(parsed(issueLine({ title: 'Fix the TLS10 fallback', body })).length, 1);
  });
});

describe('rowLabels', () => {
  it('labels a task an enhancement and a bug a bug, then the priority', () => {
    assert.deepEqual(rowLabels(issueRow()), ['enhancement', 'p2']);
    assert.deepEqual(rowLabels(issueRow({ type: 'bug', priority: 'p1' })), ['bug', 'p1']);
    assert.deepEqual(rowLabels(issueRow({ type: 'design', priority: 'p3' })), ['design', 'p3']);
  });
});

describe('planMigration', () => {
  it('opens an issue for a live task with no ref, and keeps a local row local', () => {
    const local: MigrateRow = { decision: 'local', id: 'T2', reason: 'Private.' };
    const plan = planMigration([issueRow(), local], tasksOf(testTask(), testTask({ id: 'T2', status: 'waiting' })), [REPO], allow, OFF_RULE);
    assert.deepEqual({ ...plan, creates: plan.creates.map((create) => ({ ...create, draft: writtenDraft(create.draft) })) }, {
      creates: [{ id: 'T1', draft: { repo: REPO, title: 'Add a health check', body: 'Why and what.', labels: ['enhancement', 'p2'] }, wording: { title: 'Add a health check', body: 'Why and what.' }, replaces: null, notes: [] }],
      local: [local],
      skipped: [],
      unrowed: [],
    });
  });

  it('skips a row whose task is missing or finished, issue and local alike', () => {
    const plan = planMigration([issueRow({ id: 'T9' }), issueRow(), { decision: 'local', id: 'T2', reason: 'x' }], tasksOf(testTask({ status: 'done' }), testTask({ id: 'T2', status: 'dropped' })), [REPO], allow, OFF_RULE);
    assert.deepEqual(plan.skipped, [
      { id: 'T9', reason: 'no such task in the working set' },
      { id: 'T1', reason: 'the task is done' },
      { id: 'T2', reason: 'the task is dropped' },
    ]);
    assert.deepEqual(plan.creates, []);
    assert.deepEqual(plan.local, []);
  });

  it('skips a task that holds its issue already, so a rerun opens no second one', () => {
    const plan = planMigration([issueRow()], tasksOf(testTask({ ref: `gh:${REPO}#7` })), [REPO], allow, OFF_RULE);
    assert.deepEqual(plan.skipped, [{ id: 'T1', reason: `the task has its issue already: gh:${REPO}#7` }]);
  });

  it('replaces a ref that is no issue, naming it', () => {
    const plan = planMigration([issueRow()], tasksOf(testTask({ ref: 'notes/plan.md' })), [REPO], allow, OFF_RULE);
    assert.deepEqual(plan.skipped, []);
    assert.deepEqual(
      plan.creates.map((create) => [create.id, create.replaces]),
      [['T1', 'notes/plan.md']],
    );
  });

  it("skips a repo outside the team's github.repos", () => {
    const plan = planMigration([issueRow({ repo: 'acme/other' })], tasksOf(testTask()), [REPO, 'acme/pane'], allow, OFF_RULE);
    assert.deepEqual(plan.skipped, [{ id: 'T1', reason: `acme/other is not one of github.repos (${REPO}, acme/pane)` }]);
  });

  it('asks the judge with an issue ref in the row repo, and skips with its error', () => {
    const asked: string[] = [];
    const judge: RefJudge = (task, ref) => {
      asked.push(`${task.id} ${ref}`);
      return 'not your task';
    };
    const plan = planMigration([issueRow()], tasksOf(testTask()), [REPO], judge, OFF_RULE);
    assert.deepEqual(asked, [`T1 gh:${REPO}#1`]);
    assert.deepEqual(plan.skipped, [{ id: 'T1', reason: 'not your task' }]);
  });

  it('skips a task that must stay off GitHub whatever its row says, asking no judge (T3349)', () => {
    const plan = planMigration([issueRow(), issueRow({ id: 'T2' }), issueRow({ id: 'T3' })], tasksOf(testTask({ ref: 'local: names a host' }), testTask({ id: 'T2', type: 'bug', critical: true }), testTask({ id: 'T3', owner: 'security' })), [REPO], () => 'asked', OFF_RULE);
    assert.deepEqual(plan.creates, []);
    assert.deepEqual(plan.skipped.map((skip) => skip.reason), [
      'it gets no public issue: its ref keeps it local; clear that ref first (update --ref none) once it may be public',
      'it gets no public issue: it is critical, and its issue could tell a security hole',
      'it gets no public issue: the security reviewer (security) owns it',
    ]);
  });

  it('lists each live task no row names, and leaves out finished ones', () => {
    const tasks = tasksOf(testTask(), testTask({ id: 'T3', status: 'verifying' }), testTask({ id: 'T4', status: 'done' }), testTask({ id: 'T5', status: 'in-progress' }));
    assert.deepEqual(planMigration([issueRow()], tasks, [REPO], allow, OFF_RULE).unrowed, ['T3', 'T5']);
  });
});

describe('previewMarkdown', () => {
  it('shows each issue in full, the local, skipped and unrowed tasks, and the counts', () => {
    const plan = planMigration(
      [issueRow({ type: 'bug', priority: 'p1', body: 'Line one.\n\nLine two.' }), { decision: 'local', id: 'T2', reason: 'Private.' }, issueRow({ id: 'T9' })],
      tasksOf(testTask({ ref: 'notes/plan.md' }), testTask({ id: 'T2' }), testTask({ id: 'T3' })),
      [REPO],
      allow,
      OFF_RULE,
    );
    assert.equal(
      previewMarkdown(plan),
      [
        '# issue migrate preview',
        '',
        '1 issue(s) to open, 1 kept local, 1 skipped, 1 live task(s) with no row',
        '',
        '## Issues to open',
        '',
        `### T1 → ${REPO} [bug, p1]`,
        '',
        "Replaces the task's ref notes/plan.md (kept in the task's history, not posted).",
        '',
        '**Add a health check**',
        '',
        'Line one.\n\nLine two.',
        '',
        '---',
        '',
        '## Kept local',
        '',
        '- T2: Private.',
        '',
        '## Skipped',
        '',
        '- T9: no such task in the working set',
        '',
        '## Live tasks with no row',
        '',
        '- T3',
        '',
      ].join('\n'),
    );
  });

  it('says None. for each empty part', () => {
    const empty = { creates: [], local: [], skipped: [], unrowed: [] };
    assert.equal(countsLine(empty), '0 issue(s) to open, 0 kept local, 0 skipped, 0 live task(s) with no row');
    assert.equal(previewMarkdown(empty).split('None.').length - 1, 4);
  });
});

describe('taskIssueRow', () => {
  it("makes one task's issue row from its own kind of work and priority, the wording trimmed (T3349)", () => {
    assert.deepEqual(taskIssueRow(testTask({ type: 'bug', priority: 0 }), REPO, ' Retry fails ', ' Why. ', openPostGate()), {
      ok: true,
      value: issueRow({ type: 'bug', priority: 'p1', title: 'Retry fails', body: 'Why.' }),
    });
    for (const type of [null, 'task'] as const) {
      const row = taskIssueRow(testTask({ type, priority: 3 }), REPO, 'A', 'B', openPostGate());
      assert.ok(row.ok && row.value.type === 'task' && row.value.priority === 'p3', type ?? 'null');
    }
  });

  it('refuses wording a row would be refused for: empty, naming a task id (T3349)', () => {
    assert.equal(taskIssueRow(testTask(), REPO, ' ', 'Why.', openPostGate()).ok, false);
    const named = taskIssueRow(testTask(), REPO, 'Retry fails', 'Follows T12.', openPostGate());
    assert.ok(!named.ok && /T12/u.test(named.error), JSON.stringify(named));
  });
});
