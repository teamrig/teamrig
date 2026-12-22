import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ProgramRequest, ProgramRunner, ProgramResult } from '../../../plugin-api/index.ts';
import { opencodeTranscriptReader } from './transcript.ts';
import { EXPORT_CACHE_LIMIT, listArgs, opencodeTranscriptFiles } from './transcript-files.ts';

const SESSION = 'ses_probe';
const CHILD = 'ses_child';
const AT = 1_797_870_460_000;
const PLACES = { entries: async () => [], changedAt: async () => undefined, read: async () => new Uint8Array() };

interface FakeSession {
  readonly id: string;
  readonly updated: number;
  readonly directory: string;
  readonly parent?: string | undefined;
  readonly messages: readonly Record<string, unknown>[];
}

function exportText(options: { id: string; parent?: string | undefined; directory?: string; updated: number; messages: readonly Record<string, unknown>[] }): string {
  return JSON.stringify({
    info: {
      id: options.id,
      ...(options.parent === undefined ? {} : { parentID: options.parent }),
      title: `title ${options.id}`,
      time: { created: options.updated - 1000, updated: options.updated },
      location: { directory: options.directory ?? '/project/app' },
    },
    messages: options.messages,
  });
}

function userMessage(id: string, at: number, text: string): Record<string, unknown> {
  return { id, time: { created: at }, type: 'user', text, files: [] };
}

function replyMessage(id: string, at: number, input: number, options: { parent?: boolean; variant?: string } = {}): Record<string, unknown> {
  return {
    id,
    time: { created: at, completed: at + 10 },
    type: 'assistant',
    model: { id: 'model-one', providerID: 'opencode', variant: options.variant ?? 'default' },
    content: [{ type: 'text', text: 'answer' }],
    finish: 'stop',
    cost: 0,
    tokens: { input, output: 5, reasoning: 2, cache: { read: 100, write: 10 } },
  };
}

interface FakeCli {
  readonly run: ProgramRunner;
  readonly calls: ProgramRequest[];
  readonly requests: () => readonly ProgramRequest[];
}

function fakeCli(world: { sessions: FakeSession[] }): FakeCli {
  const calls: ProgramRequest[] = [];
  const result = (stdout: string, code = 0): ProgramResult => ({ end: { kind: 'exited', code }, stdout, stderr: code === 0 ? '' : 'failed' });
  const run: ProgramRunner = async (request) => {
    calls.push(request);
    if (request.program !== 'opencode') {
      throw new Error(`unexpected program ${request.program}`);
    }
    if (JSON.stringify(request.args) === JSON.stringify(listArgs())) {
      return result(
        JSON.stringify(
          world.sessions.map((session) => ({
            id: session.id,
            updated: session.updated,
            created: session.updated - 1000,
            projectId: 'project-1',
            directory: session.directory,
          })),
        ),
      );
    }
    if (request.args[0] === 'session' && request.args[1] === 'export') {
      const session = world.sessions.find((one) => one.id === request.args[2]);
      if (session === undefined) {
        return result('', 1);
      }
      return result(exportText({ id: session.id, parent: session.parent, directory: session.directory, updated: session.updated, messages: session.messages }));
    }
    throw new Error(`unexpected args ${request.args.join(' ')}`);
  };
  return { run, calls, requests: () => calls };
}

describe('OpenCode transcript files through session export', () => {
  it('lists sessions and groups a child session with its parent as a helper transcript', async () => {
    const cli = fakeCli({
      sessions: [
        { id: SESSION, updated: AT, directory: '/project/app', messages: [userMessage('u1', AT - 500, 'hello'), replyMessage('a1', AT - 400, 1000)] },
        { id: CHILD, updated: AT + 1000, directory: '/project/app', parent: SESSION, messages: [replyMessage('a2', AT + 900, 500)] },
        { id: 'ses_old', updated: AT - 5_000_000, directory: '/project/app', messages: [] },
      ],
    });
    const port = opencodeTranscriptFiles({ run: cli.run, platform: 'linux' });
    const sessions = port.of({ entries: async () => [], changedAt: async () => undefined, read: async () => new Uint8Array() }, '/u');
    assert.ok(sessions !== undefined);
    const listed = await sessions.sessionsSince(AT - 10_000);
    assert.deepEqual(listed, [{ hostSession: SESSION, main: [`opencode:${SESSION}`], subagents: [`opencode:${CHILD}`], place: '/project/app' }]);
    assert.equal(await sessions.fileOf(SESSION, undefined), `opencode:${SESSION}`);
    assert.equal(await sessions.resumeFileOf('/project/app', SESSION), `opencode:${SESSION}`);
    assert.equal(await sessions.resumeFileOf('/project/other', SESSION), undefined);
    assert.equal(await sessions.newestIn('/project/app'), `opencode:${SESSION}`);
    assert.equal(await sessions.lastWriteOf([SESSION, CHILD]), AT + 1000);
    assert.equal(sessions.resumeFolderOf(`opencode:${SESSION}`, '', '/project/app'), '/project/app');
  });

  it('serves a handle as an append-only event-line stream the transcript reader reads', async () => {
    const world: { sessions: FakeSession[] } = {
      sessions: [
        { id: SESSION, updated: AT, directory: '/project/app', messages: [userMessage('u1', AT - 500, 'hello'), replyMessage('a1', AT - 400, 1234, { variant: 'high' })] },
      ],
    };
    const initial = world.sessions[0];
    assert.ok(initial !== undefined);
    const cli = fakeCli(world);
    const port = opencodeTranscriptFiles({ run: cli.run, platform: 'linux' });
    const places = { entries: async () => [], changedAt: async () => undefined, read: async () => new Uint8Array() };
    const sessions = port.of(places, '/u');
    const reader = port.content?.(places, '/u');
    assert.ok(sessions !== undefined && reader !== undefined);
    const handle = 'opencode:ses_probe';
    assert.equal(await reader.changedAt(handle), AT);
    const size = await reader.size(handle);
    assert.ok(size !== undefined && size > 0);
    const bytes = await reader.read(handle, 0, size);
    const lines = Buffer.from(bytes).toString('utf8').trimEnd().split('\n');
    assert.equal(lines.length, 2);
    const prompt = opencodeTranscriptReader.entry(lines[0] ?? '');
    assert.equal(prompt?.kind, 'input');
    assert.equal(prompt.kind === 'input' ? prompt.text : undefined, 'hello');
    const reply = opencodeTranscriptReader.entry(lines[1] ?? '');
    assert.equal(reply?.kind, 'reply');
    if (reply?.kind === 'reply') {
      assert.deepEqual(reply.usage, { input: 1234, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnsplit: 10, cacheRead: 100, output: 7 });
      assert.equal(reply.model, 'opencode/model-one#high');
      assert.equal(reply.effort, 'high');
      assert.equal(reply.at, AT - 400);
    }
    // Growing the session appends lines and keeps every earlier byte and changedAt moves.
    world.sessions[0] = {
      ...initial,
      updated: AT + 5000,
      messages: [...initial.messages, userMessage('u2', AT + 4000, 'next'), replyMessage('a2', AT + 4500, 456)],
    };
    assert.equal(await sessions.fileOf(SESSION, undefined), handle);
    assert.equal(await reader.changedAt(handle), AT + 5000);
    const grownSize = await reader.size(handle);
    assert.ok(grownSize !== undefined && grownSize > size);
    const earlier = await reader.read(handle, 0, size);
    assert.deepEqual(Buffer.from(earlier), Buffer.from(bytes));
    const added = await reader.read(handle, size, grownSize - size);
    const newLines = Buffer.from(added).toString('utf8').trimEnd().split('\n');
    assert.equal(newLines.length, 2);
  });

  it('caches one export per handle across several byte ranges and reads', async () => {
    const cli = fakeCli({
      sessions: [{ id: SESSION, updated: AT, directory: '/project/app', messages: [userMessage('u1', AT - 500, 'hello'), replyMessage('a1', AT - 400, 1000)] }],
    });
    const port = opencodeTranscriptFiles({ run: cli.run, platform: 'linux' });
    const places = { entries: async () => [], changedAt: async () => undefined, read: async () => new Uint8Array() };
    const reader = port.content?.(places, '/u');
    assert.ok(reader !== undefined);
    const handle = `opencode:${SESSION}`;
    const size = await reader.size(handle);
    assert.ok(size !== undefined);
    for (let offset = 0; offset < size; offset += 17) {
      await reader.read(handle, offset, Math.min(17, size - offset));
      await reader.read(handle, 0, Math.min(5, size));
    }
    await reader.changedAt(handle);
    const exports = cli.requests().filter((request) => request.args[0] === 'session' && request.args[1] === 'export');
    assert.equal(exports.length, 1, 'one export serves every byte range');
    const lists = cli.requests().filter((request) => request.args[0] === 'session' && request.args[1] === 'list');
    assert.equal(lists.length, 1, 'one list serves every size and changedAt question');
  });

  it('lists once per read across several handles and exports each session once', async () => {
    const ids = ['ses_manya', 'ses_manyb', 'ses_manyc'];
    const cli = fakeCli({
      sessions: ids.map((id) => ({
        id,
        updated: AT,
        directory: '/project/app',
        messages: [userMessage(`u-${id}`, AT - 500, 'hello'), replyMessage(`a-${id}`, AT - 400, 1000)],
      })),
    });
    const port = opencodeTranscriptFiles({ run: cli.run, platform: 'linux' });
    const reader = port.content?.(PLACES, '/u');
    assert.ok(reader !== undefined);
    for (const id of ids) {
      const handle = `opencode:${id}`;
      assert.equal(await reader.changedAt(handle), AT);
      const size = await reader.size(handle);
      assert.ok(size !== undefined);
      await reader.read(handle, 0, size);
    }
    const lists = cli.requests().filter((request) => request.args[0] === 'session' && request.args[1] === 'list');
    const exports = cli.requests().filter((request) => request.args[0] === 'session' && request.args[1] === 'export');
    assert.equal(lists.length, 1, 'one list run for every handle in the read');
    assert.equal(exports.length, ids.length, 'one export per changed session');
  });

  it('drops a cached export when a list refresh no longer shows its session', async () => {
    const world: { sessions: FakeSession[] } = {
      sessions: [{ id: SESSION, updated: AT, directory: '/project/app', messages: [userMessage('u1', AT - 500, 'hello')] }],
    };
    const cli = fakeCli(world);
    const port = opencodeTranscriptFiles({ run: cli.run, platform: 'linux' });
    const sessions = port.of(PLACES, '/u');
    const reader = port.content?.(PLACES, '/u');
    assert.ok(sessions !== undefined && reader !== undefined);
    const handle = `opencode:${SESSION}`;
    assert.equal(await reader.changedAt(handle), AT);
    const exported = (): number => cli.requests().filter((request) => request.args[0] === 'session' && request.args[1] === 'export').length;
    assert.equal(exported(), 1);
    world.sessions = [];
    assert.deepEqual(await sessions.sessionsSince(0), []);
    world.sessions = [{ id: SESSION, updated: AT, directory: '/project/app', messages: [userMessage('u1', AT - 500, 'hello')] }];
    assert.equal(await sessions.fileOf(SESSION, undefined), handle);
    assert.equal(await reader.changedAt(handle), AT);
    assert.equal(exported(), 2, 'the export was dropped with the session and read again once it came back');
  });

  it('evicts the oldest cached export past the cache limit', async () => {
    const ids = Array.from({ length: EXPORT_CACHE_LIMIT + 1 }, (_, index) => `ses_cache${index}`);
    const cli = fakeCli({
      sessions: ids.map((id) => ({ id, updated: AT, directory: '/project/app', messages: [] })),
    });
    const port = opencodeTranscriptFiles({ run: cli.run, platform: 'linux' });
    const reader = port.content?.(PLACES, '/u');
    assert.ok(reader !== undefined);
    for (const id of ids) {
      assert.equal(await reader.changedAt(`opencode:${id}`), AT);
    }
    const exported = (): number => cli.requests().filter((request) => request.args[0] === 'session' && request.args[1] === 'export').length;
    assert.equal(exported(), ids.length);
    const newest = ids.at(-1);
    const oldest = ids[0];
    assert.ok(newest !== undefined && oldest !== undefined);
    await reader.changedAt(`opencode:${newest}`);
    assert.equal(exported(), ids.length, 'the newest session stays cached');
    await reader.changedAt(`opencode:${oldest}`);
    assert.equal(exported(), ids.length + 1, 'the oldest session was evicted and is exported again');
  });

  it('throws when the session list or export fails', async () => {
    const failing: ProgramRunner = async () => ({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'no list' });
    const port = opencodeTranscriptFiles({ run: failing, platform: 'linux' });
    const sessions = port.of({ entries: async () => [], changedAt: async () => undefined, read: async () => new Uint8Array() }, '/u');
    await assert.rejects(sessions?.sessionsSince(0) ?? Promise.resolve(), /session list failed \(exited\): no list/u);
    const badJson: ProgramRunner = async () => ({ end: { kind: 'exited', code: 0 }, stdout: 'not json', stderr: '' });
    await assert.rejects(opencodeTranscriptFiles({ run: badJson, platform: 'linux' }).of(PLACES, '/u')?.sessionsSince(0) ?? Promise.resolve(), /not JSON/u);
    const notList: ProgramRunner = async () => ({ end: { kind: 'exited', code: 0 }, stdout: '{}', stderr: '' });
    await assert.rejects(opencodeTranscriptFiles({ run: notList, platform: 'linux' }).of(PLACES, '/u')?.sessionsSince(0) ?? Promise.resolve(), /not a JSON list/u);
    const badEntry: ProgramRunner = async () => ({ end: { kind: 'exited', code: 0 }, stdout: '[1]', stderr: '' });
    await assert.rejects(opencodeTranscriptFiles({ run: badEntry, platform: 'linux' }).of(PLACES, '/u')?.sessionsSince(0) ?? Promise.resolve(), /entry is not an object/u);
    const noId: ProgramRunner = async () => ({ end: { kind: 'exited', code: 0 }, stdout: '[{"updated":1}]', stderr: '' });
    await assert.rejects(opencodeTranscriptFiles({ run: noId, platform: 'linux' }).of(PLACES, '/u')?.sessionsSince(0) ?? Promise.resolve(), /names no id/u);
    const noExport: ProgramRunner = async (request) =>
      request.args[1] === 'list'
        ? { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify([{ id: SESSION, updated: AT, created: AT - 1, projectId: 'p', directory: '/project/app' }]), stderr: '' }
        : { end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gone' };
    await assert.rejects(opencodeTranscriptFiles({ run: noExport, platform: 'linux' }).of(PLACES, '/u')?.sessionsSince(0) ?? Promise.resolve(), /session export ses_probe failed \(exited\): gone/u);
  });

  it('leaves missing handles and sessions out of the lookups and reader', async () => {
    const cli = fakeCli({ sessions: [{ id: SESSION, updated: AT, directory: '/project/app', messages: [userMessage('u1', 1, 'hello')] }] });
    const port = opencodeTranscriptFiles({ run: cli.run, platform: 'linux' });
    const sessions = port.of(PLACES, '/u');
    assert.ok(sessions !== undefined);
    assert.equal(await sessions.fileOf('ses_missing', undefined), undefined);
    assert.equal(await sessions.resumeFileOf('/project/app', 'ses_missing'), undefined);
    assert.equal(await sessions.newestIn('/project/other'), undefined);
    assert.equal(await sessions.lastWriteOf(['ses_missing']), undefined);
    const reader = port.content?.(PLACES, '/u');
    assert.ok(reader !== undefined);
    assert.equal(await reader.size('not-a-handle'), undefined);
    assert.equal(await reader.size('opencode:'), undefined);
    assert.equal(await reader.size('opencode:ses_missing'), undefined);
    assert.equal(await reader.changedAt('not-a-handle'), undefined);
    await assert.rejects(reader.read('opencode:ses_missing', 0, 1), /no OpenCode session transcript for handle/u);
  });

  it('treats a child whose parent is absent as its own session and keeps the parent when only the child is recent', async () => {
    const cli = fakeCli({
      sessions: [
        { id: 'ses_parent', updated: AT - 5000, directory: '/project/app', messages: [replyMessage('a1', AT - 6000, 100)] },
        { id: CHILD, updated: AT, directory: '/project/app', parent: 'ses_parent', messages: [replyMessage('a2', AT - 100, 50)] },
        { id: 'ses_orphan', updated: AT, directory: '/project/app', parent: 'ses_absent', messages: [userMessage('u1', AT - 50, 'hi')] },
      ],
    });
    const port = opencodeTranscriptFiles({ run: cli.run, platform: 'linux' });
    const sessions = port.of(PLACES, '/u');
    const listed = await sessions?.sessionsSince(AT - 1000);
    assert.deepEqual(listed, [
      { hostSession: 'ses_orphan', main: ['opencode:ses_orphan'], subagents: [], place: '/project/app' },
      { hostSession: 'ses_parent', main: ['opencode:ses_parent'], subagents: [`opencode:${CHILD}`], place: '/project/app' },
    ]);
  });

  it('keeps the directory cached for a handle whose export has no location and uses the Windows request shape there', async () => {
    const seen: ProgramRequest[] = [];
    const run: ProgramRunner = async (request) => {
      seen.push(request);
      if (request.program === 'cmd.exe') {
        const line = request.args[3] ?? '';
        if (line.includes(' session list ')) {
          return { end: { kind: 'exited', code: 0 }, stdout: JSON.stringify([{ id: SESSION, updated: AT, created: AT - 1, projectId: 'p', directory: '/project/app' }]), stderr: '' };
        }
        return {
          end: { kind: 'exited', code: 0 },
          stdout: JSON.stringify({ info: { id: SESSION, time: { created: 1, updated: AT } }, messages: [userMessage('u1', 1, 'hi')] }),
          stderr: '',
        };
      }
      throw new Error(`unexpected program ${request.program}`);
    };
    const port = opencodeTranscriptFiles({ run, platform: 'win32' });
    const reader = port.content?.(PLACES, '/u');
    assert.ok(reader !== undefined);
    assert.ok((await reader.size(`opencode:${SESSION}`)) !== undefined);
    assert.ok(seen.every((request) => request.program === 'cmd.exe' && request.args[0] === '/d' && request.args[1] === '/s' && request.args[2] === '/c'));
  });
});

