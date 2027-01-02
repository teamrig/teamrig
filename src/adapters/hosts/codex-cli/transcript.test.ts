import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { CallUsage, InputEntry, ReplyEntry, TranscriptEntry, UnreadLine } from '../../../plugin-api/index.ts';
import {
  AT,
  compactedLine,
  customCallLine,
  customOutputLine,
  eventLine,
  failedTurnLine,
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
    assert.equal(read.key, 'token_count:12000:9000:700:0');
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

  it("names the error a turn ended on: a usage limit by teamrig's shared name, any other by Codex's own, none for a good end", () => {
    const errorOf = (line: string): string | undefined => {
      const entry = transcriptReader.entry(line);
      return entry?.kind === 'turn-end' ? entry.error : assert.fail(`read as ${entry?.kind ?? 'no entry'}, not a turn end`);
    };
    assert.equal(errorOf(failedTurnLine('usage_limit_exceeded')), 'rate_limit');
    assert.equal(errorOf(failedTurnLine('project_spend_limit_exceeded')), 'project_spend_limit_exceeded', 'no reset lifts a spend limit');
    assert.equal(errorOf(failedTurnLine({ http_connection_failed: { http_status_code: 502 } })), 'http_connection_failed');
    assert.equal(errorOf(eventLine('task_complete', { error: null })), undefined);
    assert.equal(errorOf(eventLine('task_complete')), undefined);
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

  it("reads exec_command's text output as its result: the text after Output, failed on a non-zero exit", () => {
    const header = (code: number): string => `Chunk ID: b0832e\nWall time: 0.4756 seconds\nProcess exited with code ${String(code)}\nOriginal token count: 2\nOutput:\n`;
    assert.deepEqual(input(transcriptReader.entry(plainOutputLine('call_1', `${header(0)}probe\r\n`))).results, [{ call: 'call_1', isError: false, text: 'probe\r\n', data: { exit_code: 0 } }]);
    assert.equal(input(transcriptReader.entry(plainOutputLine('call_1', `${header(1)}no such file`))).results[0]?.isError, true);
    assert.deepEqual(input(transcriptReader.entry(plainOutputLine('call_1', 'Output:\nProcess exited with code 1'))).results, [{ call: 'call_1', isError: false, text: 'Output:\nProcess exited with code 1', data: undefined }]);
  });

  it('joins a token_count Codex writes again on a resumed turn to the first by their running total, and reads an all-zero one as another kind', () => {
    const first = reply(transcriptReader.entry(tokenCountLine(12_000, 9_000, 700)));
    assert.equal(first.key, reply(transcriptReader.entry(tokenCountLine(12_000, 9_000, 700))).key);
    assert.notEqual(first.key, reply(transcriptReader.entry(tokenCountLine(12_001, 9_000, 700))).key);
    assert.equal(transcriptReader.entry(tokenCountLine(0, 0, 0))?.kind, 'other');
  });
});

describe('Codex CLI transcript reader on a recorded rollout (Codex CLI 0.171.0-alpha.13.2)', () => {
  const lines = readFileSync(new URL('./testing/rollout-sample.jsonl', import.meta.url), 'utf8').split('\n');
  const read = lines.flatMap((line, index) => {
    const entry = transcriptReader.entry(line);
    return entry === undefined ? [] : [{ line: index + 1, entry }];
  });
  const entries = read.flatMap(({ entry }) => (entry.kind === 'unread' ? [] : [entry]));
  const inputs = entries.flatMap((entry) => (entry.kind === 'input' ? [entry] : []));
  const replies = entries.flatMap((entry) => (entry.kind === 'reply' ? [entry] : []));

  it('reads every line, none unread', () => {
    assert.equal(read.length, 63);
    assert.deepEqual(
      read.filter(({ entry }) => entry.kind === 'unread'),
      [],
    );
  });

  it("reads the person's four prompts once each, and Codex's skills, context and stopped-turn notes as the host's", () => {
    assert.deepEqual(
      inputs.filter((entry) => !entry.meta && !entry.fromTool).map((entry) => entry.parts),
      [['probe-shell'], ['after'], ['probe-hang'], ['probe-hang']],
    );
    assert.deepEqual(
      inputs.filter((entry) => entry.meta).map((entry) => entry.parts[0]?.slice(0, 21)),
      ['<skills_instructions>', '<environment_context>', '<turn_aborted>\nThe us'],
    );
  });

  it("reads the shell call and its text output as the call and its result, and the model's texts once each", () => {
    assert.deepEqual(
      replies.flatMap((entry) => entry.calls),
      [{ id: 'call_1', name: 'exec_command', input: { cmd: 'echo probe' } }],
    );
    assert.deepEqual(
      inputs.flatMap((entry) => entry.results),
      [{ call: 'call_1', isError: false, text: 'probe\r\n', data: { exit_code: 0 } }],
    );
    assert.deepEqual(
      replies.flatMap((entry) => entry.texts),
      ['answer 2', 'answer 1', 'answer 2', 'answer 1'],
    );
  });

  it("counts each model call's use once by its key, adding up to the session's own running total", () => {
    const byKey = new Map<string | undefined, CallUsage>();
    for (const entry of replies) {
      if (entry.usage !== undefined && entry.usage !== 'unreadable' && !byKey.has(entry.key)) {
        byKey.set(entry.key, entry.usage);
      }
    }
    assert.equal(replies.filter((entry) => entry.usage !== undefined).length, 7);
    assert.equal(byKey.has(undefined), false);
    const sum = (pick: (usage: CallUsage) => number): number => [...byKey.values()].reduce((total, usage) => total + pick(usage), 0);
    // The last token_count's total_token_usage: 30000 input of which 5000 cached, 1500 output, over five calls.
    assert.deepEqual([byKey.size, sum((usage) => usage.input), sum((usage) => usage.cacheRead), sum((usage) => usage.output)], [5, 25_000, 5_000, 1_500]);
  });

  it('reads both compactions, and the three finished turns and the stopped one as turn ends; a killed turn would leave none', () => {
    assert.deepEqual(
      read.filter(({ entry }) => entry.kind === 'compact').map(({ line }) => line),
      [28, 51],
    );
    assert.deepEqual(
      read.filter(({ entry }) => entry.kind === 'turn-end').map(({ line }) => line),
      [21, 40, 57, 63],
    );
  });

  it("reads the interface's item_completed copies and the new world_state, token_usage_record and thread_settings_applied lines as other kinds", () => {
    const others = new Set(entries.flatMap((entry) => (entry.kind === 'other' && entry.type !== undefined ? [entry.type] : [])));
    for (const type of ['item_completed', 'world_state', 'token_usage_record', 'thread_settings_applied', 'task_started', 'reasoning']) {
      assert.equal(others.has(type), true, type);
    }
  });
});
