import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CASE_AT } from '../testing/case-records.ts';
import { doneCaseKind, doneDraft, linksIn, wasReopened, type DoneFacts, type FinishedTask } from './draft.ts';
import { headerProblems, headerRecord, sectionText, TITLE_MAX, type CaseHeader } from './record.ts';

const CONTEXT = { model: 'some-model', cli: 'some-cli', teamSize: 3 };

function facts(over: Partial<DoneFacts> = {}): DoneFacts {
  return { bug: false, critical: false, statuses: ['open', 'in-progress', 'done'], ownerDecided: false, ...over };
}

function task(over: Partial<FinishedTask> = {}): FinishedTask {
  return { id: 'T12', title: 'The sync stopped writing', owner: 'api', note: 'Lock freed on exit.', evidence: 'https://example.com/pull/7 merged', review: {}, ...over };
}

describe('which finished tasks get a draft case record', () => {
  it('gives a bug a bug draft, and a critical bug an incident draft', () => {
    assert.equal(doneCaseKind(facts({ bug: true })), 'bug');
    assert.equal(doneCaseKind(facts({ bug: true, critical: true })), 'incident');
  });

  it('gives a task done, opened again and done once more a reopen draft', () => {
    assert.equal(doneCaseKind(facts({ statuses: ['open', 'done', 'in-progress', 'done'] })), 'reopen');
  });

  it('gives a task the owner decided a decision draft', () => {
    assert.equal(doneCaseKind(facts({ ownerDecided: true })), 'decision');
  });

  it('gives any other finished task none', () => {
    assert.equal(doneCaseKind(facts()), undefined);
    // A done set again, with new evidence, is no reopen.
    assert.equal(doneCaseKind(facts({ statuses: ['open', 'done', 'done'] })), undefined);
  });

  it('takes a bug before a reopen, and a reopen before a decision', () => {
    const all = facts({ bug: true, ownerDecided: true, statuses: ['done', 'open', 'done'] });
    assert.equal(doneCaseKind(all), 'bug');
    assert.equal(doneCaseKind({ ...all, bug: false }), 'reopen');
  });
});

describe('wasReopened', () => {
  it('needs a done, then a status that opens the task again, before the last done', () => {
    assert.equal(wasReopened(['done', 'waiting', 'done']), true);
    assert.equal(wasReopened(['open', 'done']), false);
    assert.equal(wasReopened(['done', 'dropped', 'done']), false);
    assert.equal(wasReopened([]), false);
  });
});

describe('the draft a finished task gets', () => {
  it('is a header the schema takes, naming the task, its decider, context and links', () => {
    const draft = doneDraft(task(), 'bug', 'api', CONTEXT, CASE_AT);
    const header: CaseHeader = { ...draft.header, id: 'C1', status: 'draft' };
    assert.deepEqual(headerProblems(headerRecord(header)), []);
    assert.deepEqual(draft.header.tasks, ['T12']);
    assert.deepEqual(draft.header.links, ['https://example.com/pull/7']);
    assert.equal(draft.header.decidedBy, 'api');
    assert.deepEqual(draft.header.context, CONTEXT);
  });

  it('fills the body from the note, evidence and bug review, and leaves the why for the confirm', () => {
    const review = { cause: 'lock.ts:40 kept the lock', how: 'An early return skipped the release', prevent: 'A spec frees it on every path', missedTest: 'T13' };
    const { body } = doneDraft(task({ review }), 'bug', 'api', CONTEXT, CASE_AT);
    assert.match(sectionText(body, 'Situation') ?? '', /T12: The sync stopped writing[\s\S]*Cause: lock\.ts:40/);
    assert.match(sectionText(body, 'What was done') ?? '', /Lock freed on exit\.[\s\S]*Evidence: https/);
    assert.match(sectionText(body, 'What failed') ?? '', /early return[\s\S]*T13/);
    assert.equal(sectionText(body, 'What changed'), 'A spec frees it on every path');
    assert.equal(sectionText(body, 'Why'), '');
  });

  it('cuts a long title to the header limit', () => {
    const draft = doneDraft(task({ title: 'x'.repeat(TITLE_MAX + 50) }), 'decision', 'owner', CONTEXT, CASE_AT);
    assert.equal(draft.header.title.length, TITLE_MAX);
    assert.deepEqual(headerProblems(headerRecord({ ...draft.header, id: 'C2', status: 'draft' })), []);
  });
});

describe('linksIn', () => {
  it('lists each web link once, without trailing punctuation', () => {
    assert.deepEqual(linksIn('See https://a.example/1, and https://a.example/1. Also (https://b.example/x).'), ['https://a.example/1', 'https://b.example/x']);
  });
});
