import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { holdBack, refusalOutput } from './permission.ts';
import { promptRefuseOutput } from './prompt-refuse.ts';
import { refusalAmong, refusalOf } from './refusal-of.ts';

function preToolUse(permission: object): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...permission } });
}

describe('refusal of a hook output', () => {
  it('reads a PreToolUse deny and its reason, as the guards print it', () => {
    assert.deepEqual(refusalOf(refusalOutput('no push to main')), { event: 'PreToolUse', reason: 'no push to main' });
    assert.deepEqual(refusalOf(preToolUse(holdBack('ask', 'push?'))), {
      event: 'PreToolUse',
      reason: holdBack('ask', 'push?').permissionDecisionReason,
    });
  });

  it('reads a refused permission prompt and its message', () => {
    assert.deepEqual(refusalOf(promptRefuseOutput('ask the owner')), { event: 'PermissionRequest', reason: 'ask the owner' });
  });

  it('passes an allow, an ask, a prompt allow and added context', () => {
    assert.equal(refusalOf(preToolUse({ permissionDecision: 'ask', permissionDecisionReason: 'push?' })), undefined);
    assert.equal(refusalOf(preToolUse({ permissionDecision: 'allow', permissionDecisionReason: 'route' })), undefined);
    const allow = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
    assert.equal(refusalOf(allow), undefined);
    assert.equal(refusalOf(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'x' } })), undefined);
  });

  it('leaves out a Stop block, a prompt block and a deny named for another event', () => {
    assert.equal(refusalOf(JSON.stringify({ decision: 'block', reason: 'finish the task' })), undefined);
    assert.equal(refusalOf(JSON.stringify({ decision: 'block', reason: 'a secret', hookSpecificOutput: { hookEventName: 'UserPromptSubmit' } })), undefined);
    assert.equal(refusalOf(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', permissionDecision: 'deny' } })), undefined);
  });

  it('reads no refusal in text that is not a JSON object', () => {
    for (const line of ['', 'teamrig: hello', '[1,2]', '"deny"', '{"hookSpecificOutput":"deny"}']) {
      assert.equal(refusalOf(line), undefined, line);
    }
  });

  it('keeps an empty reason when the deny gives none', () => {
    assert.deepEqual(refusalOf(preToolUse({ permissionDecision: 'deny' })), { event: 'PreToolUse', reason: '' });
  });

  it('takes the first refusal among several lines', () => {
    assert.deepEqual(refusalAmong(['', 'note', refusalOutput('first'), refusalOutput('second')]), { event: 'PreToolUse', reason: 'first' });
    assert.equal(refusalAmong([]), undefined);
  });
});
