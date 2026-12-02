import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SharedHookEvent } from '../events.ts';
import { codexReads, type CodexReading } from './codex-reading.ts';

function reads(event: SharedHookEvent, reply: unknown): CodexReading {
  return codexReads(event, JSON.stringify(reply));
}

function preTool(fields: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } };
}

function approval(fields: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: fields } };
}

describe('Codex reading no reply', () => {
  it('for nothing printed, a text that is no JSON, a JSON that is no object, and every SessionEnd reply', () => {
    for (const [event, stdout] of [
      ['Stop', ''],
      ['Stop', '  \n'],
      ['SessionStart', 'plain text'],
      ['PreToolUse', '{"cut'],
      ['Stop', '[]'],
      ['SessionEnd', '{"systemMessage":"bye"}'],
    ] as const) {
      assert.equal(codexReads(event, stdout).taken, false, `${event} ${stdout}`);
    }
  });

  it('for a key its schema does not name, at the top or in hookSpecificOutput', () => {
    assert.equal(reads('Stop', { terminalSequence: 'x' }).taken, false);
    assert.equal(reads('UserPromptSubmit', { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', sessionTitle: 't' } }).taken, false);
    assert.equal(reads('Stop', { hookSpecificOutput: { hookEventName: 'Stop' } }).taken, false);
  });

  it('for a value of the wrong type, a word it does not list, a null, or another event named', () => {
    assert.equal(reads('Stop', { continue: 'no' }).taken, false);
    assert.equal(reads('Stop', { decision: 'deny', reason: 'r' }).taken, false);
    assert.equal(reads('PreToolUse', preTool({ updatedInput: null, permissionDecision: 'allow' })).taken, false);
    assert.equal(reads('SessionStart', { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: 'c' } }).taken, false);
    assert.equal(reads('PermissionRequest', approval({ message: 'no behavior' })).taken, false);
  });
});

describe('Codex reading a PreToolUse reply', () => {
  it('refuses on a deny with its reason, and keeps the context', () => {
    const reading = reads('PreToolUse', preTool({ permissionDecision: 'deny', permissionDecisionReason: ' no ', additionalContext: 'c' }));
    assert.deepEqual(reading, { taken: true, invalid: undefined, refused: 'no', allowed: false, rewrite: undefined, stopped: false, context: 'c' });
  });

  it('runs an allow with a new input as that input', () => {
    assert.deepEqual(reads('PreToolUse', preTool({ permissionDecision: 'allow', updatedInput: { command: 'ls' } })).rewrite, { command: 'ls' });
  });

  it('throws away an allow with no rewrite, an ask, a deny with no reason, and a rewrite with no allow', () => {
    for (const fields of [
      { permissionDecision: 'allow' },
      { permissionDecision: 'ask', permissionDecisionReason: 'r' },
      { permissionDecision: 'deny', permissionDecisionReason: '  ' },
      { updatedInput: { command: 'ls' } },
      { permissionDecisionReason: 'r' },
    ]) {
      const reading = reads('PreToolUse', preTool(fields));
      assert.equal(reading.taken, true, JSON.stringify(fields));
      assert.notEqual(reading.invalid, undefined, JSON.stringify(fields));
      assert.equal(reading.refused, undefined, JSON.stringify(fields));
    }
  });

  it('throws away a stop, a stop reason or a quiet flag on a tool call', () => {
    for (const reply of [{ continue: false }, { stopReason: 'r' }, { suppressOutput: true }]) {
      assert.match(reads('PreToolUse', reply).invalid ?? '', /^PreToolUse hook returned unsupported/, JSON.stringify(reply));
    }
  });

  it('reads the older top-level verdict: a block refuses, an approve or a lone reason is thrown away', () => {
    assert.equal(reads('PreToolUse', { decision: 'block', reason: 'no' }).refused, 'no');
    assert.match(reads('PreToolUse', { decision: 'block' }).invalid ?? '', /without a non-empty reason/);
    assert.match(reads('PreToolUse', { decision: 'approve' }).invalid ?? '', /decision:approve/);
    assert.match(reads('PreToolUse', { reason: 'r' }).invalid ?? '', /reason without decision/);
    assert.deepEqual(reads('PreToolUse', { systemMessage: 'n' }).refused, undefined);
  });
});

describe('Codex reading a PermissionRequest reply', () => {
  it('approves on a plain allow, and refuses on a deny with its message or its own text', () => {
    assert.equal(reads('PermissionRequest', approval({ behavior: 'allow' })).allowed, true);
    assert.equal(reads('PermissionRequest', approval({ behavior: 'deny', message: 'no' })).refused, 'no');
    assert.equal(reads('PermissionRequest', approval({ behavior: 'deny' })).refused, 'PermissionRequest hook denied approval');
  });

  it('throws away a rewrite, new permissions, an interrupt or a stop', () => {
    for (const fields of [{ updatedInput: {} }, { updatedPermissions: [] }, { interrupt: true }]) {
      assert.notEqual(reads('PermissionRequest', approval({ behavior: 'allow', ...fields })).invalid, undefined, JSON.stringify(fields));
    }
    assert.notEqual(reads('PermissionRequest', { continue: false }).invalid, undefined);
  });

  it('leaves the prompt to Codex for a reply with no decision', () => {
    const reading = reads('PermissionRequest', { systemMessage: 'n' });
    assert.equal(reading.taken, true);
    assert.equal(reading.allowed, false);
    assert.equal(reading.refused, undefined);
  });
});

describe('Codex reading a block or a stop', () => {
  for (const event of ['UserPromptSubmit', 'PostToolUse', 'SubagentStop', 'Stop'] as const) {
    it(`${event}: blocks with a reason, and throws away a block with none`, () => {
      assert.equal(reads(event, { decision: 'block', reason: ' wait ' }).refused, 'wait');
      assert.match(reads(event, { decision: 'block', reason: ' ' }).invalid ?? '', /without a non-empty reason/);
    });
  }

  it('PostToolUse: throws away a quiet flag, an MCP output and a lone reason', () => {
    assert.notEqual(reads('PostToolUse', { suppressOutput: true }).invalid, undefined);
    assert.notEqual(reads('PostToolUse', { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedMCPToolOutput: 'x' } }).invalid, undefined);
    assert.notEqual(reads('PostToolUse', { reason: 'r' }).invalid, undefined);
    assert.equal(reads('PostToolUse', { continue: false, reason: 'r' }).invalid, undefined);
  });

  it('PreCompact: stops on continue false', () => {
    assert.equal(reads('PreCompact', { continue: false, stopReason: 'later' }).stopped, true);
    assert.equal(reads('PreCompact', { decision: 'block', reason: 'r' }).taken, false);
  });
});
