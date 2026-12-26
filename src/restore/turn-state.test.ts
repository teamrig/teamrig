import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shippedTranscripts } from '../testing/shipped-transcripts.ts';
import { turnStateOf, UNKNOWN_TURN, type TurnState } from './turn-state.ts';

const reader = shippedTranscripts();
const NOW = Date.parse('2030-01-08T10:00:00Z');
const AT = new Date(NOW - 60_000).toISOString();

const NO_CALL: TurnState = { state: 'no-call', tool: undefined };
const DONE: TurnState = { state: 'call-done', tool: undefined };

function prompt(content: string, fields: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({ type: 'user', isSidechain: false, timestamp: AT, message: { role: 'user', content }, ...fields });
}

function call(id: string, name: string): string {
  return JSON.stringify({ type: 'assistant', isSidechain: false, timestamp: AT, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input: {} }] } });
}

function result(id: string, toolUseResult: Readonly<Record<string, unknown>> = { stdout: '' }): string {
  return JSON.stringify({ type: 'user', isSidechain: false, timestamp: AT, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult });
}

/** The reply the host writes in the model's place when the call to it failed. */
const FAILED = JSON.stringify({
  type: 'assistant',
  isSidechain: false,
  isApiErrorMessage: true,
  error: 'server_error',
  timestamp: AT,
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 529' }] },
});

function stateOf(lines: readonly string[], cut = false): TurnState {
  return turnStateOf(reader, `${lines.join('\n')}\n`, cut, NOW);
}

describe('turnStateOf', () => {
  it('shows no call for a turn that failed before any', () => {
    assert.deepEqual(stateOf([prompt('go'), FAILED]), NO_CALL);
  });

  it('shows every call done once each has its result', () => {
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Bash'), result('t1'), call('t2', 'Edit'), result('t2'), FAILED]), DONE);
  });

  it('shows the one open call among finished ones, with its tool', () => {
    const lines = [prompt('go'), call('t1', 'Edit'), call('t2', 'Bash'), call('t3', 'Read'), result('t3'), result('t1'), FAILED];
    assert.deepEqual(stateOf(lines), { state: 'call-open', tool: 'Bash' });
  });

  it('names no tool when open calls are of different ones', () => {
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Edit'), call('t2', 'Bash'), FAILED]), UNKNOWN_TURN);
  });

  it('leaves out the calls of the turns before', () => {
    assert.deepEqual(stateOf([prompt('first'), call('t1', 'Bash'), prompt('second'), FAILED]), NO_CALL);
  });

  it('looks past a notification that arrived while the turn ran', () => {
    const notice = prompt('<task-notification></task-notification>', { origin: { kind: 'task-notification' } });
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Bash'), notice, FAILED]), { state: 'call-open', tool: 'Bash' });
  });

  it('looks past an input whose origin the host marks with a name teamrig does not know', () => {
    const marked = prompt('something new', { origin: { kind: 'a-later-kind' } });
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Bash'), marked, FAILED]), { state: 'call-open', tool: 'Bash' });
  });

  it('looks past the summary of a compaction inside the turn', () => {
    const summary = prompt('This session is being continued', { isCompactSummary: true });
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Bash'), result('t1'), summary, FAILED]), DONE);
  });

  it('counts a helper waited for as its open call', () => {
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Agent'), FAILED]), { state: 'call-open', tool: 'Agent' });
  });

  it('counts a helper still running in the background as open, though its call has a result', () => {
    const started = result('t1', { isAsync: true, status: 'async_launched', agentId: 'a1' });
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Agent'), started, FAILED]), UNKNOWN_TURN);
  });

  it('counts a background command as done: its own end is reported', () => {
    const started = result('t1', { stdout: '', backgroundTaskId: 'b1' });
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Bash'), started, FAILED]), DONE);
  });

  it('knows no outcome when a line of the turn is torn', () => {
    const torn = call('t1', 'Bash');
    assert.deepEqual(stateOf([prompt('go'), torn.slice(0, 40), FAILED]), UNKNOWN_TURN);
    assert.deepEqual(stateOf([prompt('go'), torn.slice(0, -5), FAILED]), UNKNOWN_TURN);
  });

  it('is not held by a torn line of a turn before', () => {
    assert.deepEqual(stateOf([call('t0', 'Bash').slice(0, 40), prompt('go'), FAILED]), NO_CALL);
  });

  it('knows no outcome when the text does not hold the prompt of the turn', () => {
    assert.deepEqual(stateOf([]), UNKNOWN_TURN);
    assert.deepEqual(stateOf([call('t1', 'Bash'), result('t1'), FAILED]), UNKNOWN_TURN);
  });

  it('passes over the first line of a tail, which may be cut', () => {
    assert.deepEqual(stateOf(['"half a line"}', prompt('go'), FAILED], true), NO_CALL);
    assert.deepEqual(stateOf([prompt('go'), call('t1', 'Bash'), result('t1'), FAILED], true), UNKNOWN_TURN);
  });
});
