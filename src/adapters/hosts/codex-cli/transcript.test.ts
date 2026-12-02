import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InputEntry, ReplyEntry, TranscriptEntry, UnreadLine } from '../../../plugin-api/index.ts';
import {
  AT,
  compactedLine,
  customCallLine,
  customOutputLine,
  eventLine,
  functionCallLine,
  messageLine,
  plainOutputLine,
  reasoningLine,
  sessionMetaLine,
  shellOutputLine,
  tokenCountLine,
  turnContextLine,
} from './testing/rollout-lines.ts';
import { transcriptReader } from './transcript.ts';

type Read = TranscriptEntry | UnreadLine | undefined;

function input(entry: Read): InputEntry {
  return entry?.kind === 'input' ? entry : assert.fail(`read as ${entry?.kind ?? 'no entry'}, not an input`);
}

function reply(entry: Read): ReplyEntry {
  return entry?.kind === 'reply' ? entry : assert.fail(`read as ${entry?.kind ?? 'no entry'}, not a reply`);
}

describe('Codex CLI transcript reader', () => {
  it("reads a person's prompt as an input of its texts, with the line's time, and Codex's own context notes as the host's", () => {
    const prompt = input(transcriptReader.entry(messageLine('user', ['Fix the login page'])));
    assert.deepEqual(prompt.parts, ['Fix the login page']);
    assert.equal(prompt.meta, false);
    assert.equal(prompt.at, Date.parse(AT));
    assert.equal(input(transcriptReader.entry(messageLine('user', ['<environment_context>\n  <cwd>/work</cwd>\n</environment_context>']))).meta, true);
    assert.equal(input(transcriptReader.entry(messageLine('user', ['# AGENTS.md instructions for /work\n\nBe brief.']))).meta, true);
    assert.equal(input(transcriptReader.entry(messageLine('developer', ['<permissions instructions>']))).meta, true);
  });

  it("reads the model's message as a reply of its texts, keyed by its item id", () => {
    const read = reply(transcriptReader.entry(messageLine('assistant', ['Reading the page first.'], 'msg_1')));
    assert.deepEqual(read.texts, ['Reading the page first.']);
    assert.equal(read.key, 'msg_1');
    assert.deepEqual(read.calls, []);
    assert.equal(read.usage, undefined);
  });

  it('reads each kind of call as a reply calling it: a function call with its JSON arguments, a freeform call with none', () => {
    assert.deepEqual(reply(transcriptReader.entry(functionCallLine('call_1', 'shell', { command: ['ls'] }))).calls, [{ id: 'call_1', name: 'shell', input: { command: ['ls'] } }]);
    assert.deepEqual(reply(transcriptReader.entry(customCallLine('call_2', 'apply_patch', '*** Begin Patch'))).calls, [{ id: 'call_2', name: 'apply_patch', input: undefined }]);
  });

  it("reads a shell's output as its call's result: the output text, failed on a non-zero exit, the metadata kept", () => {
    const passed = input(transcriptReader.entry(shellOutputLine('call_1', 'three files', 0)));
    assert.equal(passed.fromTool, true);
    assert.deepEqual(passed.results, [{ call: 'call_1', isError: false, text: 'three files', data: { exit_code: 0, duration_seconds: 0.2 } }]);
    assert.equal(input(transcriptReader.entry(shellOutputLine('call_1', 'no such folder', 2))).results[0]?.isError, true);
  });

  it('reads a plain, a listed and an object output as the result, failed only on a false success mark', () => {
    assert.deepEqual(input(transcriptReader.entry(plainOutputLine('call_3', 'done'))).results, [{ call: 'call_3', isError: false, text: 'done', data: undefined }]);
    assert.deepEqual(input(transcriptReader.entry(plainOutputLine('call_3', { content: 'refused', success: false }))).results, [{ call: 'call_3', isError: true, text: 'refused', data: undefined }]);
    assert.equal(input(transcriptReader.entry(customOutputLine('call_2', 'Success. Updated the files.'))).results[0]?.text, 'Success. Updated the files.');
  });

  it("reads a token_count as a reply of no text carrying its call's use, and one of only limits as another kind", () => {
    const read = reply(transcriptReader.entry(tokenCountLine(12_000, 9_000, 700)));
    assert.deepEqual(read.usage, { input: 3_000, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: 0, cacheRead: 9_000, output: 700 });
    assert.deepEqual(read.texts, []);
    assert.equal(read.key, undefined);
    assert.deepEqual(transcriptReader.entry(eventLine('token_count', { info: null, rate_limits: null })), { at: Date.parse(AT), id: undefined, parent: undefined, session: undefined, thread: undefined, meta: false, job: undefined, kind: 'other', type: 'token_count' });
  });

  it('reads a damaged token_count as a reply whose use is unreadable, never as no use', () => {
    assert.equal(reply(transcriptReader.entry(eventLine('token_count', { info: 'none' }))).usage, 'unreadable');
  });

  it('reads a compaction as a compact entry, and a finished or stopped turn as its end', () => {
    assert.equal(transcriptReader.entry(compactedLine('Summary of the work so far.'))?.kind, 'compact');
    for (const type of ['task_complete', 'turn_complete', 'turn_aborted']) {
      assert.equal(transcriptReader.entry(eventLine(type))?.kind, 'turn-end', type);
    }
  });

  it("reads the interface's copies, reasoning, the session's meta and a turn's context as other kinds, under their own type", () => {
    const others: readonly (readonly [string, string])[] = [
      [eventLine('user_message', { message: 'Fix the login page' }), 'user_message'],
      [eventLine('agent_message', { message: 'Done.' }), 'agent_message'],
      [reasoningLine(), 'reasoning'],
      [sessionMetaLine('0198c1d2-7a41-7c30-9f5e-3b6a2d4e8f10'), 'session_meta'],
      [turnContextLine('gpt-5.2-codex'), 'turn_context'],
    ];
    for (const [line, type] of others) {
      const read = transcriptReader.entry(line);
      assert.equal(read?.kind === 'other' ? read.type : read?.kind, type, line);
    }
  });

  it('gives no entry for a line none of the kinds asked can be, before parsing it', () => {
    assert.equal(transcriptReader.entry(messageLine('user', ['Fix it']), ['reply', 'compact']), undefined);
    assert.equal(transcriptReader.entry(tokenCountLine(1, 0, 1), ['turn-end']), undefined);
    assert.equal(transcriptReader.entry(eventLine('turn_aborted', { reason: 'interrupted' }), ['turn-end'])?.kind, 'turn-end');
    assert.equal(transcriptReader.entry('{"type":"event_msg"', ['title']), undefined);
    assert.equal(transcriptReader.entry(shellOutputLine('call_1', '"role":"assistant"', 0), ['reply']), undefined);
  });

  it('says a torn line or a non-object is unread, and gives no entry for a blank one', () => {
    assert.deepEqual(transcriptReader.entry(messageLine('user', ['Fix it']).slice(0, 30)), { kind: 'unread', reason: 'damaged' });
    assert.deepEqual(transcriptReader.entry('[1, 2]'), { kind: 'unread', reason: 'not-an-object' });
    assert.equal(transcriptReader.entry(' \r'), undefined);
  });

  it('names no plan slug: Codex files no plan under a name', () => {
    assert.equal(transcriptReader.lastPlanSlug([messageLine('user', ['plan it']), functionCallLine('call_9', 'update_plan', { plan: [] })].join('\n')), undefined);
  });
});
