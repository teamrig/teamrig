import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextLoop } from 'node:timers/promises';
import type { Files } from '../core/files.ts';
import { NewerDataError, toJsonlLine } from '../core/jsonl.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeHostDriver } from '../testing/fake-host-driver.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { AskLog } from './ask-log.ts';
import { EventLog } from './event-log.ts';
import type { MessageFact } from './records.ts';
import { HeadlessRunner } from './runner.ts';
import { SessionList, type OwnedSession } from './session-list.ts';

const LIST = 'state/headless/sessions.json';
const ARCHIVE = 'state/archive';

interface Running {
  readonly runner: HeadlessRunner;
  readonly driver: FakeHostDriver;
  readonly list: SessionList;
  readonly problems: string[];
}

/** A runner over `files` whose one driver is claude-code's; a second one over the same files is its successor. */
function runnerOn(files: Files = new MemoryFiles()): Running {
  const problems: string[] = [];
  const driver = new FakeHostDriver();
  const shared = { files, clock: new FakeClock('2030-01-01T10:00:00Z'), mutex: new InlineMutex(), redact: (text: string) => text };
  const list = new SessionList(files, LIST);
  const runner = new HeadlessRunner({
    list,
    asks: new AskLog(shared, { live: 'state/headless/asks.jsonl', archive: ARCHIVE }),
    events: (id) => new EventLog({ ...shared, announce: () => undefined }, { folder: 'state/headless/events', archive: ARCHIVE }, id),
    driver: (host) => (host === 'claude-code' ? driver : undefined),
    program: () => () => Promise.reject(new Error('the fake driver starts no program')),
    report: (problem) => problems.push(problem),
  });
  return { runner, driver, list, problems };
}

function session(id: string, host = 'claude-code'): OwnedSession {
  return {
    id,
    host,
    start: {
      folder: 'C:/work/shop',
      name: id,
      model: undefined,
      effort: undefined,
      settingsFile: undefined,
      sandbox: undefined,
      approval: undefined,
      network: undefined,
      pinsInConfig: false,
      writeFolders: [],
    },
    conversation: undefined,
  };
}

function message(text: string): MessageFact {
  return { kind: 'message', from: 'owner', text, wake: false };
}

async function listed({ list }: Running): Promise<string[]> {
  return (await list.read()).sessions.map(({ id }) => id);
}

describe('HeadlessRunner', () => {
  it('owns and lists a session from its start to its stop, and hands it its orders', async () => {
    const on = runnerOn();
    assert.deepEqual(await on.runner.start(session('dev')), { kind: 'started' });
    assert.deepEqual([on.runner.sessions, await listed(on)], [['dev'], ['dev']]);
    assert.equal((await on.runner.message('dev', message('one'))).kind, 'taken');
    await nextLoop();
    assert.deepEqual(on.driver.latest.sent, ['one']);
    assert.equal((await on.runner.interrupt('dev')).kind, 'delivered');
    assert.equal(await on.runner.stop('dev'), true);
    assert.deepEqual([on.runner.sessions, await listed(on)], [[], []]);
  });

  it('refuses an order for a session it does not own', async () => {
    const { runner } = runnerOn();
    const refused = { kind: 'refused', reason: 'no session dev runs with no tab' };
    assert.deepEqual(await runner.message('dev', message('one')), refused);
    assert.deepEqual(await runner.interrupt('dev'), refused);
    assert.deepEqual(await runner.answer('dev', { ask: 'a-1', answer: { kind: 'allow' }, by: 'owner', where: 'app' }), refused);
    assert.equal(await runner.stop('dev'), false);
  });

  it('refuses a name that is no session name, as it names a file, and a session that runs already', async () => {
    const on = runnerOn();
    assert.equal((await on.runner.start(session('../dev'))).kind, 'refused');
    const both = await Promise.all([on.runner.start(session('dev')), on.runner.start(session('dev'))]);
    assert.deepEqual(both.map(({ kind }) => kind), ['started', 'refused']);
    assert.equal(on.driver.sessions.length, 1);
  });

  it('keeps nothing of a session that cannot start: a failing program, an AI CLI with no driver, a list it cannot write', async () => {
    const files = new FaultyFiles(new MemoryFiles());
    const on = runnerOn(files);
    on.driver.refusal = 'no program';
    assert.deepEqual(await on.runner.start(session('dev')), { kind: 'refused', reason: 'no program' });
    assert.deepEqual(await on.runner.start(session('docs', 'other-cli')), { kind: 'refused', reason: 'teamrig cannot run other-cli with no tab' });
    assert.deepEqual([on.runner.sessions, await listed(on)], [[], []]);
    on.driver.refusal = undefined;
    files.fail('write', LIST, systemError('ENOSPC'));
    assert.equal((await on.runner.start(session('dev'))).kind, 'refused');
    assert.deepEqual([on.runner.sessions, on.driver.sessions.length], [[], 0]);
  });

  it('goes on in each listed conversation after a restart, and reports one that cannot', async () => {
    const files = new MemoryFiles();
    const before = runnerOn(files);
    await before.runner.start(session('dev'));
    before.driver.latest.tell({ kind: 'started', conversation: 'c-1' });
    await nextLoop();
    await before.list.put(session('docs', 'other-cli'));

    const after = runnerOn(files);
    await after.runner.resume();
    assert.deepEqual(after.driver.sessions.map(({ start }) => start.resume), ['c-1']);
    assert.deepEqual(after.runner.sessions, ['dev', 'docs']);
    assert.deepEqual(after.problems, ['session docs could not go on: teamrig cannot run other-cli with no tab']);
  });

  it('says that a damaged list may miss a session, and starts none from a list a newer teamrig wrote', async () => {
    const damaged = runnerOn(new MemoryFiles({ [LIST]: 'not a list' }));
    await damaged.runner.resume();
    assert.match(damaged.problems[0] ?? '', /list of sessions .* is damaged/);
    const newer = runnerOn(new MemoryFiles({ [LIST]: toJsonlLine({ v: 99, sessions: [session('dev')] }) }));
    await assert.rejects(newer.runner.resume(), NewerDataError);
    assert.equal(newer.driver.sessions.length, 0);
  });

  it('retires for its successor: no session starts, the running turn ends first, the list stays', async () => {
    const files = new MemoryFiles();
    const old = runnerOn(files);
    await old.runner.start(session('dev'));
    await old.runner.message('dev', message('one'));
    await nextLoop();
    const retired = old.runner.retire();
    assert.equal(old.runner.retire(), retired);
    assert.equal((await old.runner.start(session('docs'))).kind, 'refused');
    assert.equal((await old.runner.message('dev', message('two'))).kind, 'taken');
    old.driver.latest.completes('1');
    await retired;
    assert.deepEqual(old.driver.latest.sent, ['one']);

    const next = runnerOn(files);
    await next.runner.resume();
    await nextLoop();
    assert.deepEqual(next.driver.latest.sent, ['two']);
  });
});
