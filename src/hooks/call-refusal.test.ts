import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HOOK_EVENTS } from '../ports/host/index.ts';
import { callRefusalOf, REFUSAL_EVENTS } from './call-refusal.ts';
import { heldBack, refusal } from './permission.ts';

describe('callRefusalOf', () => {
  it('reads a refusal before a tool call ran and its reason, as the guards reply', () => {
    assert.deepEqual(callRefusalOf('tool-start', refusal('no push to main')), { event: 'tool-start', reason: 'no push to main' });
    const asked = heldBack('ask', 'push?');
    assert.ok(asked.verdict?.kind === 'deny');
    assert.deepEqual(callRefusalOf('tool-start', asked), { event: 'tool-start', reason: asked.verdict.reason });
  });

  it('reads a refused permission prompt, a block too', () => {
    assert.deepEqual(callRefusalOf('permission-prompt', refusal('ask the owner')), { event: 'permission-prompt', reason: 'ask the owner' });
    assert.deepEqual(callRefusalOf('permission-prompt', { verdict: { kind: 'block', reason: 'held' } }), { event: 'permission-prompt', reason: 'held' });
  });

  it('passes an allow, a rewrite, added context and no verdict', () => {
    assert.equal(callRefusalOf('tool-start', { verdict: { kind: 'allow', reason: 'route' } }), undefined);
    assert.equal(callRefusalOf('tool-start', { verdict: { kind: 'rewrite', input: {} } }), undefined);
    assert.equal(callRefusalOf('tool-start', { context: 'x' }), undefined);
    assert.equal(callRefusalOf('permission-prompt', {}), undefined);
  });

  it('leaves out a refusal on every event that stops no tool call: a stop block, a prompt block for a secret', () => {
    for (const event of HOOK_EVENTS.filter((name) => !REFUSAL_EVENTS.some((refusing) => refusing === name))) {
      assert.equal(callRefusalOf(event, { verdict: { kind: 'block', reason: 'a secret' } }), undefined, event);
      assert.equal(callRefusalOf(event, refusal('no')), undefined, event);
    }
  });

  it('keeps an empty reason when the refusal gives none', () => {
    assert.deepEqual(callRefusalOf('tool-start', refusal('')), { event: 'tool-start', reason: '' });
  });

  it('carries reached paths or words when the refusal names any, omitting blank ones', () => {
    assert.deepEqual(callRefusalOf('tool-start', refusal('guarded', ['/u/.teamrig/current', '  '])), {
      event: 'tool-start',
      reason: 'guarded',
      reached: ['/u/.teamrig/current'],
    });
    assert.deepEqual(callRefusalOf('permission-prompt', { verdict: { kind: 'block', reason: 'held', reached: ['cd /other'] } }), {
      event: 'permission-prompt',
      reason: 'held',
      reached: ['cd /other'],
    });
    assert.deepEqual(callRefusalOf('tool-start', { verdict: { kind: 'deny', reason: 'no', reached: [' '] } }), {
      event: 'tool-start',
      reason: 'no',
    });
  });
});
