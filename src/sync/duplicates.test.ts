import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { duplicateFinds, duplicateLine, duplicateRunLine, NAMED_FINDS, type DuplicateFind } from './duplicates.ts';

const NOW = new Date('2030-01-20T12:00:00.000Z');
const THRESHOLD = 0.35;

const MIRRORED = [
  testTask({ id: 'T1', ref: 'gh:acme/web#1', title: 'Login fails with an expired token', description: 'The login page loops when the session token expired.' }),
  testTask({ id: 'T2', ref: 'gh:acme/web#2', title: 'Dark theme for the settings page', description: 'Add a dark theme.' }),
];

describe('duplicateFinds', () => {
  it("names a new issue's mirrored look-alikes by ref and task, and none for an issue like no other", () => {
    const tasks = [
      ...MIRRORED,
      testTask({ id: 'T3', ref: 'gh:acme/web#3', title: 'Login fails once the token expired', description: 'The session token expired and login loops.' }),
      testTask({ id: 'T4', ref: 'gh:acme/web#4', title: 'Export invoices as CSV', description: 'A button to download invoices.' }),
    ];
    const finds = duplicateFinds([{ id: 'T3', ref: 'gh:acme/web#3' }, { id: 'T4', ref: 'gh:acme/web#4' }], tasks, NOW, 14, THRESHOLD);
    assert.deepEqual(
      finds.map((find) => [find.issue.id, find.candidates.map((candidate) => [candidate.ref, candidate.id])]),
      [['T3', [['gh:acme/web#1', 'T1']]], ['T4', []]],
    );
    assert.ok((finds[0]?.candidates[0]?.score ?? 0) >= THRESHOLD);
  });

  it("skips a task whose ref is not an issue's, and one the tasks lack, and reads nothing for no new issue", () => {
    const tasks = [...MIRRORED, testTask({ id: 'T5', ref: 'jira:WEB-1', title: 'Login fails with an expired token' })];
    assert.deepEqual(duplicateFinds([{ id: 'T5', ref: 'jira:WEB-1' }, { id: 'T9', ref: 'gh:acme/web#9' }], tasks, NOW, 14, THRESHOLD), []);
    assert.deepEqual(duplicateFinds([], tasks, NOW, 14, THRESHOLD), []);
  });
});

describe('duplicateLine and duplicateRunLine', () => {
  const find = (number: number, candidates: DuplicateFind['candidates']): DuplicateFind => ({ issue: { id: `T${number}`, ref: `gh:acme/web#${number}` }, candidates });
  const like: DuplicateFind['candidates'] = [{ ref: 'gh:acme/web#1', id: 'T1', score: 0.52 }, { ref: 'gh:acme/api#4', id: undefined, score: 0.4 }];

  it('posts nothing when no new issue has a candidate', () => {
    assert.equal(duplicateLine([find(3, []), find(4, [])], THRESHOLD), undefined);
    assert.equal(duplicateLine([], THRESHOLD), undefined);
  });

  it('names only the new issues with candidates, by ref, task and score, then how many more', () => {
    assert.equal(
      duplicateLine([find(3, like), find(4, [])], THRESHOLD),
      'GitHub sync: 1 new issue(s) like mirrored ones at or above 0.35 (github.similarThreshold): T3 gh:acme/web#3 may duplicate gh:acme/web#1 T1 0.52, gh:acme/api#4 - 0.40. Judge each with teamrig issue similar <owner/name#n>',
    );
    const many = Array.from({ length: NAMED_FINDS + 2 }, (_, index) => find(10 + index, like));
    const text = duplicateLine(many, THRESHOLD) ?? '';
    assert.match(text, /^GitHub sync: 7 new issue\(s\) /);
    assert.match(text, /; and 2 more\. Judge each/);
    assert.ok(!text.includes('T15 '), 'the sixth is counted, not named');
  });

  it("gives the run's line for each new issue, candidates or none", () => {
    assert.equal(duplicateRunLine(find(4, []), THRESHOLD), 'DUPLICATES T4 gh:acme/web#4: none at or above 0.35 (github.similarThreshold)');
    assert.equal(duplicateRunLine(find(3, like), THRESHOLD), 'DUPLICATES T3 gh:acme/web#3: gh:acme/web#1 T1 0.52, gh:acme/api#4 - 0.40 at or above 0.35 (github.similarThreshold)');
  });
});
