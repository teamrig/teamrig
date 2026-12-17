import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { testTask } from '../testing/task.ts';
import { designHint } from './design-hint.ts';

describe('designHint', () => {
  it('asks to mark an untyped task whose title opens with Design or Technical design, in any case', () => {
    const hint = 'T7 looks like a design: mark it with teamrig update T7 --type design';
    assert.equal(designHint(testTask({ id: 'T7', title: 'Design an efficient merge flow' })), hint);
    assert.equal(designHint(testTask({ id: 'T7', title: 'technical DESIGN: the queue' })), hint);
    assert.equal(designHint(testTask({ id: 'T7', title: '  Design: S1 marks' })), hint);
  });

  it('stays quiet on a typed task, on a title that only mentions a design, and on a word that starts with design', () => {
    assert.equal(designHint(testTask({ title: 'Design an efficient merge flow', type: 'task' })), undefined, '--type task');
    assert.equal(designHint(testTask({ title: 'Design an efficient merge flow', type: 'design' })), undefined);
    assert.equal(designHint(testTask({ title: 'Fix the design page' })), undefined);
    assert.equal(designHint(testTask({ title: 'Designer handoff notes' })), undefined);
    assert.equal(designHint(testTask({ title: 'Technical debt sweep' })), undefined);
  });
});
