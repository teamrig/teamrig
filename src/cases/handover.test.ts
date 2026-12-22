import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { caseHeader } from '../testing/case-records.ts';
import { SecretScanner } from '../core/secrets.ts';
import { capturedAs, HANDOVER_CASES_MAX, handoverCases, handoverDraft } from './handover.ts';
import { headerProblems, headerRecord, sectionText, TITLE_MAX } from './record.ts';

const CONTEXT = { model: 'some-model', cli: 'some-cli 1.0', teamSize: 3 };

function handover(...lines: string[]): string {
  return ['## State', '', 'Where things are.', '', '## Decisions and dead ends', '', ...lines, '', '## Next steps', '', '1. Push it.'].join('\n');
}

describe('a handover read for its decisions and dead ends (#2931 point 6)', () => {
  it('reads each line of the section as a decision or a dead end, with the tasks it ends with', () => {
    const read = handoverCases(
      handover('- decision: Keep period.json as it is until the fix ships (T12, T14)', '- dead-end: A sed edit with backticks trips the push guard (t7)', '* Dead end: polling the queue every minute'),
    );
    assert.deepEqual(read, {
      cases: [
        { kind: 'decision', title: 'Keep period.json as it is until the fix ships', tasks: ['T12', 'T14'] },
        { kind: 'dead-end', title: 'A sed edit with backticks trips the push guard', tasks: ['T7'] },
        { kind: 'dead-end', title: 'polling the queue every minute', tasks: [] },
      ],
      overCap: 0,
      unread: 0,
      secret: 0,
    });
  });

  it('keeps a parenthesis that is no task list in the title, and names each task once', () => {
    const [aside, twice] = handoverCases(handover('- decision: Ship on Monday (after the reset)', '- decision: One branch (T3, T3)')).cases;
    assert.deepEqual(aside, { kind: 'decision', title: 'Ship on Monday (after the reset)', tasks: [] });
    assert.deepEqual(twice?.tasks, ['T3']);
  });

  it('reads nothing from a handover with no such section, or lines only under other headings', () => {
    assert.deepEqual(handoverCases('## State\n\n- decision: not here\n\n## Next steps\n'), { cases: [], overCap: 0, unread: 0, secret: 0 });
    assert.deepEqual(handoverCases('## Decisions and dead endsville\n\n- decision: no\n').cases, []);
  });

  it('counts the lines that do not read as one, and those past the cap', () => {
    const many = Array.from({ length: HANDOVER_CASES_MAX + 2 }, (_, at) => `- decision: choice ${at + 1}`);
    const read = handoverCases(handover('Some prose.', '- idea: not a kind', '- decision:   ', ...many));
    assert.equal(read.cases.length, HANDOVER_CASES_MAX);
    assert.deepEqual([read.overCap, read.unread], [2, 3]);
  });

  it('leaves out a line holding a secret, counting it apart, before the cap', () => {
    const scanner = new SecretScanner(['zz-secret-[0-9]+']);
    const many = Array.from({ length: HANDOVER_CASES_MAX }, (_, at) => `- decision: choice ${at + 1}`);
    const read = handoverCases(handover('- decision: Rotate zz-secret-42 next week (T3)', '- idea: zz-secret-7', ...many), scanner);
    assert.deepEqual([read.cases.length, read.overCap, read.unread, read.secret], [HANDOVER_CASES_MAX, 0, 0, 2]);
    assert.ok(!JSON.stringify(read.cases).includes('zz-secret'));
    assert.equal(handoverCases(handover('- decision: Rotate zz-secret-42')).secret, 0, 'the built-in shapes alone');
  });

  it('cuts a long line to a title the schema takes', () => {
    const [one] = handoverCases(handover(`- dead-end: ${'x'.repeat(TITLE_MAX + 50)}`)).cases;
    assert.equal(one?.title.length, TITLE_MAX);
  });
});

describe('the draft record of a handover line', () => {
  it('is decided by the session that wrote the handover, linked to its tasks, a header the schema takes', () => {
    const draft = handoverDraft({ kind: 'dead-end', title: 'Retrying hid the lock, see https://example.com/pull/7.', tasks: ['T12'] }, 'api', CONTEXT, Date.parse('2026-12-04T12:00:00.000Z'));
    assert.deepEqual(draft.header, {
      kind: 'dead-end',
      title: 'Retrying hid the lock, see https://example.com/pull/7.',
      tasks: ['T12'],
      links: ['https://example.com/pull/7'],
      areas: [],
      decidedBy: 'api',
      at: Date.parse('2026-12-04T12:00:00.000Z'),
      context: CONTEXT,
      supersedes: [],
    });
    assert.deepEqual(headerProblems(headerRecord({ ...draft.header, id: 'C1', status: 'draft' })), []);
    assert.equal(sectionText(draft.body, 'Situation'), "Named in api's handover at a context refresh, about T12.");
    assert.equal(sectionText(draft.body, 'What failed'), 'Retrying hid the lock, see https://example.com/pull/7.');
  });

  it('puts a decision under What was done', () => {
    const draft = handoverDraft({ kind: 'decision', title: 'Keep the old parser', tasks: [] }, 'api', CONTEXT, 0);
    assert.equal(sectionText(draft.body, 'What was done'), 'Keep the old parser');
    assert.equal(sectionText(draft.body, 'Situation'), "Named in api's handover at a context refresh.");
  });

  it("knows a line an earlier start wrote, by its record: this session's record of the same kind and title", () => {
    const one = { kind: 'decision', title: 'Keep the old parser', tasks: [] } as const;
    const existing = [caseHeader({ id: 'C2', title: 'Other' }), caseHeader({ id: 'C5', kind: 'decision', title: 'Keep the old parser', decidedBy: 'api' })];
    assert.equal(capturedAs(existing, one, 'api'), 'C5');
    assert.equal(capturedAs(existing, one, 'web'), undefined);
    assert.equal(capturedAs(existing, { ...one, kind: 'dead-end' }, 'api'), undefined);
  });
});
