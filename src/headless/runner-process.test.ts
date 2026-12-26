import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextLoop } from 'node:timers/promises';
import type { FolderPrivacyVerdict } from '../core/folder-privacy.ts';
import { numberField } from '../core/guards.ts';
import { parseObject } from '../core/jsonl.ts';
import { FileLock } from '../core/lock.ts';
import { kitCurrentPath, kitCurrentRecordPath } from '../kit/kit-versions.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeHostDriver } from '../testing/fake-host-driver.ts';
import { FakeServe, FAKE_FREE_PORT } from '../testing/fake-serve.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { seedKitHome } from '../testing/kit-home.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { fakeBodyReader } from '../testing/serve-request.ts';
import { AskLog } from './ask-log.ts';
import { askRunner, type RunnerAsk } from './channel-client.ts';
import { parseRunnerRecord, runnerRecordText } from './channel-record.ts';
import { ORDER_ANSWER_MAC_HEADER } from './channel-signing.ts';
import { EventLog } from './event-log.ts';
import type { HeadlessOrder } from './orders.ts';
import { GONE_LOOKS, RUNNER_HEARTBEAT_MS, RUNNER_IDLE_MS, RUNNER_LOCK_TIMINGS, RUNNER_PASS_MS, runHeadless, type RunnerEnd } from './runner-process.ts';
import { HeadlessRunner } from './runner.ts';
import { SessionList, type OwnedSession } from './session-list.ts';

const KIT_HOME = '/opt/team/.teamrig';
const VERSION = '0.606.0';
const NEWER = '0.607.0';
const LIST = 'state/headless/sessions.json';
const LOCK = 'state/headless/runner.lock';
const RECORD = 'state/headless/runner.key';
const ARCHIVE = 'state/archive';
/** More passes than any case needs, so a runner that never ends fails its case and does not hang the run. */
const MOST_PASSES = 400;

/** What a case does at the pass `pass`, counted from 1, before the runner looks. */
type AtPass = (pass: number) => void | Promise<void>;

interface Options {
  readonly files?: MemoryFiles;
  /** The files the lock is kept in, when not `files`. */
  readonly lockFiles?: FaultyFiles;
  readonly privacy?: FolderPrivacyVerdict;
  /** Why no successor can start. */
  readonly successorFails?: Error;
}

/** One runner's process over files, a clock and a listener held in memory. */
class Life {
  readonly files: MemoryFiles;
  readonly clock = new FakeClock('2030-01-01T10:00:00Z');
  readonly driver = new FakeHostDriver();
  readonly machine = new FakeServe();
  readonly stop = new AbortController();
  readonly problems: string[] = [];
  readonly list: SessionList;
  /** Whether the lock was free at each start of a successor. */
  readonly successors: boolean[] = [];
  private readonly options: Options;
  /** What went wrong in the case itself: the runner takes it for a failure of its own, so `run` tells it. */
  private readonly broken: unknown[] = [];
  private passes = 0;
  private minted = 0;

  constructor(options: Options = {}) {
    this.options = options;
    this.files = options.files ?? new MemoryFiles();
    this.list = new SessionList(this.files, LIST);
  }

  async run(atPass: AtPass = () => undefined): Promise<RunnerEnd> {
    const { files, clock, machine } = this;
    const end = await runHeadless({
      kitHome: KIT_HOME,
      folderPrivacy: { judge: (path) => Promise.resolve(this.options.privacy ?? { kind: 'private', path }) },
      files,
      clock,
      sleep: async (ms) => {
        clock.advance(ms);
        this.passes += 1;
        const pass = this.passes;
        await nextLoop();
        try {
          assert.ok(pass <= MOST_PASSES, 'the runner did not end');
          await atPass(pass);
        } catch (error) {
          this.broken.push(error);
          throw error;
        }
      },
      lock: new FileLock(LOCK, RUNNER_LOCK_TIMINGS, {
        files: this.options.lockFiles ?? files,
        clock,
        sleep: clock.sleep,
        pid: 4242,
        alive: () => true,
        newId: () => this.mint(),
      }),
      runner: () => this.runner(),
      listener: machine.ports.listener,
      store: machine.ports.recordAt(RECORD),
      mint: () => this.mint(),
      pid: 4242,
      version: VERSION,
      stop: this.stop.signal,
      startSuccessor: async () => {
        this.successors.push((await files.read(LOCK)) === undefined);
        if (this.options.successorFails !== undefined) {
          throw this.options.successorFails;
        }
      },
      report: (problem) => this.problems.push(problem),
    });
    assert.deepEqual(this.broken, []);
    return end;
  }

  /** Gives the runner that listens now `order`, as a teamrig process does. */
  async ask(order: HeadlessOrder): Promise<RunnerAsk> {
    return askRunner(order, RECORD, {
      readText: (path) => Promise.resolve(this.machine.records.get(path)),
      mint: () => this.mint(),
      send: async ({ method, path, headers, body }) => {
        const { handler } = this.machine;
        if (handler === undefined) {
          return undefined;
        }
        const url = new URL(path, 'http://127.0.0.1');
        const reply = await handler({ method, path: url.pathname, query: url.searchParams, headers: new Map(Object.entries(headers)), readBody: fakeBodyReader(body) });
        assert.equal(reply.kind, 'answer');
        return { status: reply.status, answerMac: reply.headers[ORDER_ANSWER_MAC_HEADER], body: typeof reply.body === 'string' ? Buffer.from(reply.body, 'utf8') : reply.body };
      },
    });
  }

  async listed(): Promise<string[]> {
    return (await this.list.read()).sessions.map(({ id }) => id);
  }

  private mint(): string {
    this.minted += 1;
    return `minted-value-${String(this.minted).padStart(8, '0')}`;
  }

  private runner(): HeadlessRunner {
    const { files, clock, list } = this;
    const shared = { files, clock, mutex: new InlineMutex(), redact: (text: string) => text };
    return new HeadlessRunner({
      list,
      asks: new AskLog(shared, { live: 'state/headless/asks.jsonl', archive: ARCHIVE }),
      events: (id) => new EventLog({ ...shared, announce: () => undefined }, { folder: 'state/headless/events', archive: ARCHIVE }, id),
      driver: () => this.driver,
      program: () => () => Promise.reject(new Error('the fake driver starts no program')),
      report: (problem) => this.problems.push(problem),
    });
  }
}

function session(id: string): OwnedSession {
  return {
    id,
    host: 'claude-code',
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

function message(text: string): HeadlessOrder {
  return { order: 'message', id: 'dev', message: { kind: 'message', from: 'owner', text, wake: false } };
}

/** What `life` left behind of its lock, its record and its listener. */
async function left({ files, machine }: Life): Promise<readonly unknown[]> {
  return [await files.read(LOCK), machine.records.get(RECORD), machine.handler];
}

const NOTHING_LEFT = [undefined, undefined, undefined];

describe('runHeadless', () => {
  it('takes orders under the key it recorded, and ends once it has owned no session for a while', async () => {
    const life = new Life();
    const asks: RunnerAsk[] = [];
    let stoppedAt = 0;
    const end = await life.run(async (pass) => {
      if (pass === 1) {
        const record = parseRunnerRecord(life.machine.records.get(RECORD) ?? '');
        assert.deepEqual([record?.port, record?.pid, record?.version], [FAKE_FREE_PORT, 4242, VERSION]);
        asks.push(await life.ask({ order: 'start', session: session('dev') }));
      }
      if (pass === 60) {
        asks.push(await life.ask({ order: 'sessions' }), await life.ask({ order: 'stop', id: 'dev' }));
        stoppedAt = life.clock.now();
      }
    });
    assert.deepEqual(end, { kind: 'idle' });
    assert.deepEqual(asks, [
      { kind: 'answered', answer: { kind: 'started' } },
      { kind: 'answered', answer: { kind: 'sessions', sessions: ['dev'] } },
      { kind: 'answered', answer: { kind: 'stopped' } },
    ]);
    assert.ok(life.clock.now() - stoppedAt >= RUNNER_IDLE_MS - RUNNER_PASS_MS, 'it stays a while for the next order');
    assert.deepEqual([await left(life), life.successors, life.problems], [NOTHING_LEFT, [], []]);
  });

  it('writes no key into a kit home others can read', async () => {
    const life = new Life({ privacy: { kind: 'open', path: KIT_HOME, who: ['its group'], fix: ['chmod 700'] } });
    const end = await life.run();
    assert.equal(end.kind, 'refused');
    assert.deepEqual([life.machine.privateWrites, await life.files.read(LOCK)], [[], undefined]);
  });

  it('leaves the team to the runner that has the lock', async () => {
    const files = new MemoryFiles();
    const first = new Life({ files });
    const second = new Life({ files });
    const found: RunnerEnd[] = [];
    await first.run(async (pass) => {
      if (pass === 1) {
        found.push(await second.run());
      }
    });
    assert.deepEqual([found, second.machine.privateWrites], [[{ kind: 'runs-already' }], []]);
  });

  it('goes on in the sessions a former runner left', async () => {
    const life = new Life();
    await life.list.put({ ...session('dev'), conversation: 'c-1' });
    const end = await life.run((pass) => {
      if (pass === 3) {
        life.stop.abort();
      }
    });
    assert.deepEqual(end, { kind: 'stopped' });
    assert.deepEqual(life.driver.sessions.map(({ start }) => start.resume), ['c-1']);
    assert.deepEqual([await life.listed(), await left(life)], [['dev'], NOTHING_LEFT]);
  });

  it('keeps its sessions and their turns while the teamrig serve that gave the order ends and another starts', async () => {
    const life = new Life();
    const asks: RunnerAsk[] = [];
    // Each ask is a teamrig process of its own: it reads the record anew and keeps nothing for the next.
    const end = await life.run(async (pass) => {
      if (pass === 1) {
        await life.ask({ order: 'start', session: session('dev') });
        await life.ask(message('one'));
      }
      // Between the two no process asks for longer than a runner with no session would stay.
      if (pass === 90) {
        asks.push(await life.ask({ order: 'sessions' }));
        life.driver.latest.completes('done');
      }
      if (pass === 92) {
        await life.ask(message('two'));
      }
      if (pass === 95) {
        life.stop.abort();
      }
    });
    assert.deepEqual([end, asks], [{ kind: 'stopped' }, [{ kind: 'answered', answer: { kind: 'sessions', sessions: ['dev'] } }]]);
    assert.equal(life.driver.sessions.length, 1, 'the program was started once');
    assert.deepEqual(life.driver.latest.sent, ['one', 'two']);
  });

  it('ends for a newer teamrig once its running turn ended, then starts its successor on a free lock', async () => {
    const life = new Life();
    await seedKitHome(life.files, KIT_HOME, VERSION);
    await life.list.put(session('dev'));
    const asks: RunnerAsk[] = [];
    const end = await life.run(async (pass) => {
      if (pass === 2) {
        await life.ask(message('one'));
      }
      if (pass === 4) {
        await seedKitHome(life.files, KIT_HOME, NEWER);
      }
      // Longer than the lock's life, so it must be kept while the turn runs on.
      if (pass === 100) {
        assert.deepEqual(life.successors, []);
        const keptAt = numberField(parseObject((await life.files.read(LOCK)) ?? '') ?? {}, 'at') ?? 0;
        assert.ok(life.clock.now() - keptAt <= RUNNER_HEARTBEAT_MS + 2 * RUNNER_PASS_MS, 'the lock is kept');
        asks.push(await life.ask({ order: 'start', session: session('docs') }));
        life.driver.latest.completes('done');
      }
    });
    assert.deepEqual(end, { kind: 'superseded', version: NEWER });
    assert.deepEqual([life.successors, life.driver.latest.sent, await life.listed()], [[true], ['one'], ['dev']]);
    assert.deepEqual(asks.map((ask) => (ask.kind === 'answered' ? ask.answer.kind : ask.kind)), ['refused']);
    assert.deepEqual(await left(life), NOTHING_LEFT);
  });

  it('says when its successor could not be started, and leaves it the sessions', async () => {
    const life = new Life({ successorFails: new Error('no program') });
    await seedKitHome(life.files, KIT_HOME, VERSION);
    await life.list.put(session('dev'));
    const end = await life.run(async (pass) => {
      if (pass === 2) {
        await seedKitHome(life.files, KIT_HOME, NEWER);
      }
    });
    assert.deepEqual([end, await life.listed()], [{ kind: 'superseded', version: NEWER }, ['dev']]);
    assert.match(life.problems[0] ?? '', /newer runner could not be started.*no program/);
  });

  it('ends its sessions in mid-turn once teamrig is uninstalled, and not for an update half way', async () => {
    const life = new Life();
    await seedKitHome(life.files, KIT_HOME, VERSION);
    await life.list.put(session('dev'));
    let goneAt = 0;
    const end = await life.run(async (pass) => {
      if (pass === 2) {
        await life.ask(message('one'));
        await life.files.remove(kitCurrentPath(KIT_HOME));
      }
      if (pass === 2 + GONE_LOOKS - 1) {
        await seedKitHome(life.files, KIT_HOME, VERSION);
      }
      if (pass === 20) {
        assert.deepEqual(await life.listed(), ['dev'], 'a version that came back ends nothing');
        await life.files.remove(kitCurrentPath(KIT_HOME));
        await life.files.remove(kitCurrentRecordPath(KIT_HOME));
        goneAt = life.clock.now();
      }
    });
    assert.deepEqual(end, { kind: 'uninstalled' });
    assert.ok(life.clock.now() - goneAt >= (GONE_LOOKS - 1) * RUNNER_PASS_MS);
    assert.deepEqual([await life.listed(), life.successors, await left(life)], [[], [], NOTHING_LEFT]);
  });

  it('ends when another process took its lock, and leaves that one its lock and its record', async () => {
    const life = new Life();
    await life.list.put(session('dev'));
    const taken = JSON.stringify({ pid: 5353, at: life.clock.now(), id: 'another-taking' });
    const record = runnerRecordText({ port: 5151, pid: 5353, version: NEWER, key: 'k'.repeat(43) });
    const end = await life.run(async (pass) => {
      if (pass === 2) {
        await life.files.write(LOCK, taken);
        life.machine.records.set(RECORD, record);
      }
    });
    assert.deepEqual(end, { kind: 'lost' });
    assert.deepEqual([await life.files.read(LOCK), life.machine.records.get(RECORD), await life.listed()], [taken, record, ['dev']]);
  });

  it('says when its lock cannot be written, and ends once any start may take it over', async () => {
    const files = new MemoryFiles();
    const lockFiles = new FaultyFiles(files);
    const life = new Life({ files, lockFiles });
    await life.list.put(session('dev'));
    const startedAt = life.clock.now();
    const end = await life.run((pass) => {
      if (pass === 1) {
        lockFiles.fail('write', LOCK, systemError('ENOSPC'));
      }
    });
    assert.deepEqual(end, { kind: 'lost' });
    assert.ok(life.clock.now() - startedAt >= RUNNER_LOCK_TIMINGS.ttlMs);
    assert.equal(life.problems.length, 1);
    assert.match(life.problems[0] ?? '', /lock could not be kept/);
  });

  it('starts nothing from records a newer teamrig wrote, and frees the lock', async () => {
    const life = new Life({ files: new MemoryFiles({ [LIST]: `${JSON.stringify({ v: 99, sessions: [session('dev')] })}\n` }) });
    const end = await life.run();
    assert.equal(end.kind, 'failed');
    assert.deepEqual([life.driver.sessions.length, await left(life)], [0, NOTHING_LEFT]);
  });
});
