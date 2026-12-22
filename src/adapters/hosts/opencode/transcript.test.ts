import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { InputEntry, ReplyEntry, TranscriptEntry } from '../../../plugin-api/index.ts';
import { PROGRAM } from './launch-args.ts';
import { exportArgs, exportTranscript, OpenCodeExportError, opencodeRequest, opencodeTranscriptReader, parseExport, readSessionExport } from './transcript.ts';

const SAMPLE = readFileSync(new URL('./testing/export-sample.json', import.meta.url), 'utf8');

type Read = TranscriptEntry | { readonly kind: 'unread' } | undefined;

function input(entry: Read): InputEntry {
  return entry?.kind === 'input' ? entry : assert.fail(`read as ${entry?.kind ?? 'no entry'}, not an input`);
}

function reply(entry: Read): ReplyEntry {
  return entry?.kind === 'reply' ? entry : assert.fail(`read as ${entry?.kind ?? 'no entry'}, not a reply`);
}

const exportOf = (messages: readonly unknown[]): string => JSON.stringify({ info: { id: 'ses_probe' }, messages });

const assistant = (content: unknown, extra: Readonly<Record<string, unknown>> = {}): unknown => ({
  id: 'msg_a1',
  time: { created: 1 },
  type: 'assistant',
  content,
  ...extra,
});

const user = (extra: Readonly<Record<string, unknown>> = {}): unknown => ({
  id: 'msg_u1',
  time: { created: 1 },
  type: 'user',
  text: 'hi',
  files: [],
  ...extra,
});

describe('the OpenCode session export', () => {
  const parsed = parseExport(SAMPLE);

  it('reads the session id and maps a prompt, two replies, a tool result and the idle turn end in order', () => {
    assert.equal(parsed.session, 'ses_probe');
    assert.deepEqual(
      parsed.entries.map((entry) => entry.kind),
      ['input', 'reply', 'input', 'reply', 'turn-end'],
    );
  });

  it("reads the person's prompt as an input of the session's own thread", () => {
    const prompt = input(parsed.entries[0]);
    assert.equal(prompt.text, 'Read hello.txt and reply.');
    assert.equal(prompt.origin, 'person');
    assert.equal(prompt.thread, 'main');
    assert.equal(prompt.meta, false);
    assert.equal(prompt.session, 'ses_probe');
    assert.equal(prompt.id, 'msg_u1');
    assert.equal(prompt.at, 1050);
  });

  it('reads an assistant message as a reply with its model, variant, usage and tool call', () => {
    const first = reply(parsed.entries[1]);
    assert.deepEqual(first.texts, []);
    assert.equal(first.model, 'opencode/model-one#default');
    assert.equal(first.effort, undefined);
    assert.equal(first.key, 'msg_a1');
    assert.deepEqual(first.calls, [{ id: 'call-1', name: 'read', input: { path: 'hello.txt' } }]);
    assert.deepEqual(first.usage, { input: 140, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: 0, cacheRead: 6336, output: 68 });
    const second = reply(parsed.entries[3]);
    assert.deepEqual(second.texts, ['HELLO']);
    assert.equal(second.model, 'opencode/model-one#high');
    assert.equal(second.effort, 'high');
  });

  it('reads the completed tool state as an input that answers its call', () => {
    const result = input(parsed.entries[2]);
    assert.equal(result.fromTool, true);
    assert.equal(result.text, undefined);
    assert.equal(result.thread, 'main');
    assert.deepEqual(result.results, [
      { call: 'call-1', isError: false, text: 'Read file hello.txt\n1: HELLO', data: { truncated: false } },
    ]);
  });

  it('reads a failed tool state as an error result with its message', () => {
    const failed = parseExport(
      JSON.stringify({
        info: { id: 'ses_probe' },
        messages: [
          {
            id: 'msg_a1',
            time: { created: 10 },
            type: 'assistant',
            content: [
              {
                type: 'tool',
                id: 'call-9',
                name: 'read',
                state: { status: 'error', input: { path: 'gone.txt' }, error: { type: 'tool.execution', message: 'File not found' } },
              },
            ],
          },
        ],
      }),
    ).entries;
    const result = input(failed[1]);
    assert.deepEqual(result.results, [{ call: 'call-9', isError: true, text: 'File not found', data: undefined }]);
  });

  it('reads a child session export as the helper thread', () => {
    const child = parseExport(
      JSON.stringify({
        info: { id: 'ses_child', parentID: 'ses_parent' },
        messages: [{ id: 'msg_u1', time: { created: 1 }, type: 'user', text: 'count', files: [] }],
      }),
    );
    assert.equal(input(child.entries[0]).thread, 'helper');
  });

  it('refuses loudly an export or message shape it does not know', () => {
    assert.throws(() => parseExport('not json'), OpenCodeExportError);
    assert.throws(() => parseExport('[]'), /not a JSON object/u);
    assert.throws(() => parseExport('{}'), /no info object and messages list/u);
    assert.throws(() => parseExport('{"info":{},"messages":[]}'), /names no session id/u);
    assert.throws(() => parseExport('{"info":{"id":"s"},"messages":[{"type":"mystery"}]}'), /type "mystery" this reader does not know/u);
    assert.throws(
      () => parseExport('{"info":{"id":"s"},"messages":[{"id":"m","type":"assistant","content":[{"type":"video"}]}]}'),
      /content part has type "video" this reader does not know/u,
    );
    assert.throws(
      () => parseExport('{"info":{"id":"s"},"messages":[{"id":"m","type":"assistant","content":[{"type":"tool","id":"c","name":"read","state":{"status":"weird"}}]}]}'),
      /status "weird" this reader does not know/u,
    );
    assert.throws(
      () => parseExport('{"info":{"id":"s"},"messages":[{"id":"m","type":"idle","outcome":"cancelled"}]}'),
      /outcome "cancelled" this reader does not know/u,
    );
  });

  it('reads malformed or incomplete usage as unreadable, keeping the sum when only reasoning is absent', () => {
    const cases: ReadonlyArray<{ readonly name: string; readonly tokens: unknown; readonly usage: unknown }> = [
      { name: 'tokens not an object', tokens: 'not an object', usage: 'unreadable' },
      { name: 'cache not an object', tokens: { input: 1, output: 2, reasoning: 0, cache: 'not an object' }, usage: 'unreadable' },
      { name: 'cache read not a number', tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 'bad', write: 0 } }, usage: 'unreadable' },
      { name: 'cache write not a number', tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 'bad' } }, usage: 'unreadable' },
      { name: 'missing input', tokens: { output: 2, reasoning: 0, cache: { read: 0, write: 0 } }, usage: 'unreadable' },
      { name: 'missing output', tokens: { input: 1, reasoning: 0, cache: { read: 0, write: 0 } }, usage: 'unreadable' },
      {
        name: 'missing reasoning',
        tokens: { input: 1, output: 2, cache: { read: 0, write: 0 } },
        usage: { input: 1, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: 0, cacheRead: 0, output: 2 },
      },
    ];
    for (const fixture of cases) {
      const entries = parseExport(exportOf([assistant([{ type: 'text', text: 'ok' }], { tokens: fixture.tokens })])).entries;
      assert.deepEqual(reply(entries[0]).usage, fixture.usage, fixture.name);
    }
  });

  it('reads a model object only when it names both a provider and a model id, and a string model as written', () => {
    const cases: ReadonlyArray<{ readonly name: string; readonly model: unknown; readonly expected: string | undefined }> = [
      { name: 'without id', model: { providerID: 'opencode' }, expected: undefined },
      { name: 'with providerID and id', model: { id: 'model-one', providerID: 'opencode' }, expected: 'opencode/model-one' },
      { name: 'string', model: 'opencode/model-one', expected: 'opencode/model-one' },
    ];
    for (const fixture of cases) {
      const entries = parseExport(exportOf([assistant([{ type: 'text', text: 'ok' }], { model: fixture.model })])).entries;
      assert.equal(reply(entries[0]).model, fixture.expected, fixture.name);
    }
  });

  it('reads a plain string tool error as its message', () => {
    const entries = parseExport(
      exportOf([
        assistant([
          { type: 'tool', id: 'call-1', name: 'read', state: { status: 'error', input: {}, error: 'plain failure' } },
        ]),
      ]),
    ).entries;
    const result = input(entries[1]);
    assert.deepEqual(result.results, [{ call: 'call-1', isError: true, text: 'plain failure', data: undefined }]);
  });

  it('reads a plain string assistant error as the failed reply error', () => {
    const entries = parseExport(exportOf([assistant([{ type: 'text', text: 'ok' }], { error: 'plain failure' })])).entries;
    const failed = reply(entries[0]);
    assert.equal(failed.failed, true);
    assert.equal(failed.error, 'plain failure');
  });

  it('reads a completed tool call with no content as an empty text result', () => {
    const entries = parseExport(
      exportOf([assistant([{ type: 'tool', id: 'call-1', name: 'read', state: { status: 'completed', input: {} } }])]),
    ).entries;
    const result = input(entries[1]);
    assert.deepEqual(result.results, [{ call: 'call-1', isError: false, text: '', data: undefined }]);
  });

  it('reads pending and running tool calls without a result yet', () => {
    for (const status of ['pending', 'running']) {
      const entries = parseExport(
        exportOf([
          assistant([
            { type: 'tool', id: 'call-1', name: 'read', state: { status, input: { path: 'hello.txt' } } },
          ]),
        ]),
      ).entries;
      assert.equal(entries.length, 1, status);
      const call = reply(entries[0]).calls[0];
      assert.equal(call?.id, 'call-1', status);
      assert.equal(call?.name, 'read', status);
    }
  });

  it('refuses every malformed export shape, naming the message and part it rejects', () => {
    const cases: ReadonlyArray<{ readonly name: string; readonly messages: readonly unknown[]; readonly error: RegExp }> = [
      {
        name: 'tool content not a list',
        messages: [assistant([{ type: 'tool', id: 'call-1', name: 'read', state: { status: 'completed', input: {}, content: 'not a list' } }])],
        error: /message 0 content 0: the tool content is not a list of parts/u,
      },
      {
        name: 'non-text part',
        messages: [assistant([{ type: 'tool', id: 'call-1', name: 'read', state: { status: 'completed', input: {}, content: [{ type: 'image', text: 'x' }] } }])],
        error: /message 0 content 0: the tool content holds a part that is not text/u,
      },
      {
        name: 'empty text',
        messages: [assistant([{ type: 'tool', id: 'call-1', name: 'read', state: { status: 'completed', input: {}, content: [{ type: 'text' }] } }])],
        error: /message 0 content 0: the tool content text part holds no text/u,
      },
      {
        name: 'assistant without id',
        messages: [assistant([{ type: 'text', text: 'ok' }], { id: undefined })],
        error: /message 0: an assistant message names no id/u,
      },
      {
        name: 'assistant without content',
        messages: [assistant(undefined)],
        error: /message 0: an assistant message has no content list/u,
      },
      {
        name: 'part not an object',
        messages: [assistant([null])],
        error: /message 0 content 0: content part is not an object/u,
      },
      {
        name: 'empty text part',
        messages: [assistant([{ type: 'text' }])],
        error: /message 0 content 0: a text part holds no text/u,
      },
      {
        name: 'empty reasoning part',
        messages: [assistant([{ type: 'reasoning' }])],
        error: /message 0 content 0: a reasoning part holds no text/u,
      },
      {
        name: 'tool part without callID',
        messages: [assistant([{ type: 'tool', name: 'read', state: { status: 'pending' } }])],
        error: /message 0 content 0: a tool part names no call id or tool/u,
      },
      {
        name: 'tool part without state',
        messages: [assistant([{ type: 'tool', id: 'call-1', name: 'read' }])],
        error: /message 0 content 0: a tool part has no state/u,
      },
      {
        name: 'message without type',
        messages: [{ id: 'msg_u1', time: { created: 1 } }],
        error: /message 0: a message has no type/u,
      },
      {
        name: 'user message without text',
        messages: [user({ text: undefined })],
        error: /message 0: a user message has no text/u,
      },
      {
        name: 'files not a list',
        messages: [user({ files: 'not a list' })],
        error: /message 0: a user message's files is not a list/u,
      },
      {
        name: 'message not an object',
        messages: [null],
        error: /message 0 is not an object/u,
      },
    ];
    for (const fixture of cases) {
      assert.throws(
        () => parseExport(exportOf(fixture.messages)),
        (error: unknown) => {
          assert.ok(error instanceof OpenCodeExportError, fixture.name);
          assert.match(error.message, fixture.error, fixture.name);
          return true;
        },
        fixture.name,
      );
    }
  });
});

describe('the OpenCode event and message lines', () => {
  it('reads a run-json text reply, a tool_use result and a step_finish usage line', () => {
    const text = reply(opencodeTranscriptReader.entry(JSON.stringify({ type: 'text', sessionID: 'ses_probe', timestamp: 5, part: { id: 'p1', type: 'text', text: 'JSONOK' } })));
    assert.deepEqual(text.texts, ['JSONOK']);
    assert.equal(text.session, 'ses_probe');
    assert.equal(text.at, 5);

    const result = input(
      opencodeTranscriptReader.entry(
        JSON.stringify({
          type: 'tool_use',
          sessionID: 'ses_probe',
          timestamp: 6,
          part: { type: 'tool', id: 'call-1', tool: 'read', state: { status: 'completed', input: {}, content: [{ type: 'text', text: 'HELLO' }] } },
        }),
      ),
    );
    assert.deepEqual(result.results, [{ call: 'call-1', isError: false, text: 'HELLO', data: undefined }]);

    const finish = reply(
      opencodeTranscriptReader.entry(
        JSON.stringify({ type: 'step_finish', sessionID: 'ses_probe', timestamp: 7, part: { id: 'p2', messageID: 'msg_a1', type: 'step-finish', tokens: { input: 4, output: 2, reasoning: 1, cache: { read: 3, write: 0 } } } }),
      ),
    );
    assert.equal(finish.key, 'msg_a1');
    assert.deepEqual(finish.usage, { input: 4, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: 0, cacheRead: 3, output: 3 });
  });

  it('filters event lines by only, and handles blank, torn, non-object and unknown lines', () => {
    const textLine = JSON.stringify({ type: 'text', sessionID: 'ses_probe', timestamp: 5, part: { id: 'p1', type: 'text', text: 'JSONOK' } });
    assert.equal(opencodeTranscriptReader.entry(textLine, ['reply'])?.kind, 'reply');
    assert.equal(opencodeTranscriptReader.entry(textLine, ['input']), undefined);
    assert.equal(opencodeTranscriptReader.entry(''), undefined);
    assert.equal(opencodeTranscriptReader.entry('  \r'), undefined);
    assert.deepEqual(opencodeTranscriptReader.entry('{"type":"user"'), { kind: 'unread', reason: 'damaged' });
    assert.deepEqual(opencodeTranscriptReader.entry('[]'), { kind: 'unread', reason: 'not-an-object' });
    const other = opencodeTranscriptReader.entry(JSON.stringify({ type: 'mystery' }));
    assert.equal(other?.kind, 'other');
    assert.equal(opencodeTranscriptReader.lastPlanSlug(SAMPLE), undefined);
  });

  it('returns an UnreadLine, never other, when an export message line reaches entry', () => {
    const lines = [
      JSON.stringify({ type: 'user', id: 'msg_u1', time: { created: 1 }, text: 'hi', files: [] }),
      JSON.stringify(assistant([{ type: 'text', text: 'ok' }])),
      JSON.stringify({ type: 'idle', outcome: 'succeeded' }),
    ];
    for (const line of lines) {
      const read = opencodeTranscriptReader.entry(line);
      assert.equal(read?.kind, 'unread', line);
      assert.notEqual(read?.kind, 'other', line);
    }
  });

  it('never drops an assistant export line tool results: entry returns unread and parseExport keeps the reply and result', () => {
    const line = JSON.stringify(
      assistant([
        { type: 'text', text: 'ok' },
        { type: 'tool', id: 'call-1', name: 'read', state: { status: 'completed', input: { path: 'hello.txt' }, content: [{ type: 'text', text: 'HELLO' }] } },
      ]),
    );
    const fromEntry = opencodeTranscriptReader.entry(line);
    assert.equal(fromEntry?.kind, 'unread');
    const entries = parseExport(exportOf([JSON.parse(line)])).entries;
    assert.equal(reply(entries[0]).calls.length, 1);
    assert.equal(input(entries[1]).results.length, 1);
  });

  it('a step_start event is another kind, never read as a prompt or a reply', () => {
    const start = opencodeTranscriptReader.entry(JSON.stringify({ type: 'step_start', sessionID: 'ses_probe', part: {} }));
    assert.equal(start?.kind, 'other');
  });

  it('reads an event line whose value throws OpenCodeExportError as unread, never other', () => {
    const unread = opencodeTranscriptReader.entry(
      JSON.stringify({
        type: 'tool_use',
        sessionID: 'ses_probe',
        timestamp: 8,
        part: { type: 'tool', id: 'call-1', state: { status: 'completed', input: {}, content: 'not a list' } },
      }),
    );
    assert.equal(unread?.kind, 'unread');
    assert.notEqual(unread?.kind, 'other');
  });

  it('reads an event line with no entries as other rather than a transcript entry', () => {
    const other = opencodeTranscriptReader.entry('{}');
    assert.equal(other?.kind, 'other');
  });
});

describe('reading the export through OpenCode CLI', () => {
  it('runs the OpenCode program session export <id> --standalone, reads its stdout, and refuses a failed run', async () => {
    const seen: unknown[] = [];
    const parsed = await readSessionExport(async (request) => {
      seen.push(request);
      return { end: { kind: 'exited', code: 0 }, stdout: SAMPLE, stderr: '' };
    }, 'ses_probe');
    assert.deepEqual(seen, [{ program: PROGRAM, args: ['session', 'export', 'ses_probe', '--standalone'] }]);
    assert.equal(PROGRAM, 'opencode');
    assert.equal(parsed.session, 'ses_probe');
    await assert.rejects(
      readSessionExport(async () => ({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'no session' }), 'ses_probe'),
      /opencode session export ses_probe failed \(exited\): no session/u,
    );
    await assert.rejects(readSessionExport(async () => ({ end: { kind: 'exited', code: 0 }, stdout: '', stderr: '' }), 'ses_probe'), OpenCodeExportError);
  });

  it('refuses a blank or flag-like session id before starting the program', () => {
    assert.throws(() => exportArgs(' '), OpenCodeExportError);
    assert.throws(() => exportArgs('--standalone'), OpenCodeExportError);
    assert.deepEqual(exportArgs('ses_probe'), ['session', 'export', 'ses_probe', '--standalone']);
  });
});

describe('the OpenCode command line through cmd.exe', () => {
  const RECORDED = [
    'ses_d6b7bc21fffeLDYXTiK7ovOwVt',
    'ses_d6b79d81bffe4zqARDivdZl0hc',
    'ses_d6691e1e4ffeXwZgrQFanqujaC',
    'ses_d7fb0f928ffeeZdReu1PMx8v32',
    'ses_d7fad6295ffe2LuEOXDqweSgYS',
  ] as const;

  it('accepts every session id recorded on the 2.5.1 proof page and builds the plain cmd.exe line', () => {
    for (const session of RECORDED) {
      assert.deepEqual(exportArgs(session), ['session', 'export', session, '--standalone']);
    }
    const line = `opencode session export ${RECORDED[2]} --standalone`;
    assert.deepEqual(opencodeRequest('win32', exportArgs(RECORDED[2])), { program: 'cmd.exe', args: ['/d', '/s', '/c', line] });
    assert.ok(!line.includes('"') && !line.includes("'"), 'the line has no quote for cmd.exe to pair or drop');
  });

  it('runs OpenCode directly on POSIX with no shell', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      assert.deepEqual(opencodeRequest(platform, exportArgs(RECORDED[0])), {
        program: PROGRAM,
        args: ['session', 'export', RECORDED[0], '--standalone'],
      });
    }
  });

  it('refuses a session id with a quote, &, %, ^, a space or a newline before anything runs', async () => {
    const unsafe = ['ses_closed"quote', 'ses_amp&ersand', 'ses_percent%path', 'ses_caret^word', 'ses_bang!word', 'ses_pipe|word', 'ses_has space', 'ses_line\nbreak', 'ses_cr\rbreak'];
    for (const session of [...unsafe, 'ses_', 'ses-dash']) {
      assert.throws(() => exportArgs(session), OpenCodeExportError, session);
      let ran = false;
      await assert.rejects(
        readSessionExport(async () => {
          ran = true;
          return { end: { kind: 'exited', code: 0 }, stdout: SAMPLE, stderr: '' };
        }, session),
        OpenCodeExportError,
        session,
      );
      assert.equal(ran, false, `${JSON.stringify(session)} started the program`);
    }
    for (const session of unsafe) {
      assert.throws(() => opencodeRequest('win32', ['session', 'export', session, '--standalone']), OpenCodeExportError, session);
    }
  });

  it('refuses any command word outside the safe set rather than quoting it', () => {
    for (const word of ['ses_a"b', 'ses_a&b', 'ses_a%b', 'ses_a^b', 'ses_a!b', 'ses_a|b', 'ses_a<b', 'ses_a>b', 'ses_a b', 'ses_a\nb', 'ses_a\tb', "ses_a'b"]) {
      assert.throws(() => opencodeRequest('win32', ['session', 'export', word, '--standalone']), OpenCodeExportError, word);
    }
    assert.throws(() => opencodeRequest('win32', ['session', 'list', '--format', 'json', '--standalone;calc']), OpenCodeExportError);
  });
});

describe('the OpenCode transcript stream built from the export', () => {
  it('reads the export info it needs for a handle: child parent, title, folder and update time', () => {
    const child = parseExport(
      JSON.stringify({
        info: { id: 'ses_child', parentID: 'ses_parent', title: 'helper title', time: { created: 1, updated: 77 }, location: { directory: '/project/app' } },
        messages: [],
      }),
    );
    assert.deepEqual([child.session, child.parent, child.title, child.directory, child.updatedAt], ['ses_child', 'ses_parent', 'helper title', '/project/app', 77]);
  });

  it('keeps the bytes of earlier entries when the session grows, and entry reads the grown stream', () => {
    const first = parseExport(
      JSON.stringify({
        info: { id: 'ses_probe', time: { created: 1, updated: 10 } },
        messages: [
          { id: 'u1', time: { created: 10 }, type: 'user', text: 'hello', files: [] },
          {
            id: 'a1',
            time: { created: 20, completed: 30 },
            type: 'assistant',
            model: { id: 'm', providerID: 'opencode', variant: 'high' },
            content: [{ type: 'tool', id: 'c1', name: 'read', state: { status: 'completed', input: { path: 'a' }, content: [{ type: 'text', text: 'res' }] } }],
            finish: 'tool-calls',
            tokens: { input: 10, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
          },
        ],
      }),
    );
    const secondExport = parseExport(
      JSON.stringify({
        info: { id: 'ses_probe', time: { created: 1, updated: 90 } },
        messages: [
          { id: 'u1', time: { created: 10 }, type: 'user', text: 'hello', files: [] },
          {
            id: 'a1',
            time: { created: 20, completed: 30 },
            type: 'assistant',
            model: { id: 'm', providerID: 'opencode', variant: 'high' },
            content: [{ type: 'tool', id: 'c1', name: 'read', state: { status: 'completed', input: { path: 'a' }, content: [{ type: 'text', text: 'res' }] } }],
            finish: 'tool-calls',
            tokens: { input: 10, output: 2, reasoning: 3, cache: { read: 4, write: 5 } },
          },
          { id: 'u2', time: { created: 50 }, type: 'user', text: 'next', files: [] },
          {
            id: 'a2',
            time: { created: 60, completed: 70 },
            type: 'assistant',
            model: { id: 'm', providerID: 'opencode', variant: 'default' },
            content: [{ type: 'text', text: 'done' }],
            finish: 'stop',
            tokens: { input: 20, output: 1, reasoning: 0, cache: { read: 6, write: 0 } },
          },
        ],
      }),
    );
    const earlier = exportTranscript(first);
    const grown = exportTranscript(secondExport);
    assert.ok(earlier.length > 0);
    assert.ok(grown.startsWith(earlier));
    const entries = grown.trimEnd().split('\n').map((line) => opencodeTranscriptReader.entry(line));
    assert.deepEqual(entries.map((one) => one?.kind), ['input', 'reply', 'input', 'input', 'reply']);
    const secondReply = reply(entries[1] ?? undefined);
    assert.equal(secondReply.model, 'opencode/m#high');
    assert.equal(secondReply.effort, 'high');
    assert.deepEqual(secondReply.usage, { input: 10, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: 5, cacheRead: 4, output: 5 });
    assert.deepEqual(secondReply.calls, [{ id: 'c1', name: 'read', input: { path: 'a' } }]);
  });
});

