import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { referenceTerminal, type ReferenceOptions } from '../conformance/index.ts';
import type { Mutex } from '../core/lock.ts';
import type { OpenAnswer, PaneAnswer, PaneOpen, TerminalPort } from '../plugin-api/index.ts';
import { BusyMutex } from '../testing/busy-mutex.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { closeHosted, endHosted, HOST_OPEN_WAIT_MS, hostStandingOf, openInHost, recordedHost, type HostOpenDeps, type ReachedHost } from './host-open.ts';
import { HostPanes, type HostSession } from './host-panes.ts';
import { HostTokens, parseHostTokens, type HostToken } from './host-tokens.ts';
import type { ListedProcess } from './session-processes.ts';

const RECORD = '/kit/teams/app/state/host-panes.json';
const PATH = '/opt/tiles/host';
const WHO = { team: 'app', session: 'alpha' };
const PANE = { title: '[app] alpha', folder: '/w', argv: ['node', 'launch'], window: undefined, focus: 'keep' } as const;
const START = 1_000_000_000;

function launcher(pid: number, session: string, team?: string): ListedProcess {
  const commandLine = `node /opt/main.js launch ${session}${team === undefined ? '' : ` --team ${team}`}`;
  return { info: { pid, parentPid: 1, name: 'node', commandLine } };
}

/** The lock of the record, noting whether it is held. */
class NotedLock implements Mutex {
  held = false;

  async run<T>(task: () => Promise<T>): Promise<T> {
    assert.equal(this.held, false, 'the lock is taken once at a time');
    this.held = true;
    try {
      return await task();
    } finally {
      this.held = false;
    }
  }
}

/** A team with one pinned host, `tiles`, and what each spec changes of it. */
class Bench {
  readonly files = new MemoryFiles();
  readonly lock = new NotedLock();
  readonly clock = new FakeClock(START);
  readonly sent: string[] = [];
  readonly world;
  readonly hosts = new Map<string, ReachedHost>();
  readonly deps: HostOpenDeps;
  listed: readonly ListedProcess[] | undefined = [];
  tokenText: string | undefined;
  private ids = 0;

  constructor(answers: { open?: (request: PaneOpen) => Promise<OpenAnswer>; close?: () => Promise<PaneAnswer> } = {}, options: ReferenceOptions = {}) {
    const { port, world } = referenceTerminal(options);
    this.world = world;
    const noted: TerminalPort = {
      ...port,
      open: (request) => this.send('open', () => (answers.open === undefined ? port.open(request) : answers.open(request))),
      close: (pane) => this.send(`close ${pane}`, () => (answers.close === undefined ? port.close(pane) : answers.close())),
    };
    this.hosts.set('tiles', { path: PATH, port: noted });
    this.deps = {
      panes: new HostPanes(RECORD, this.files, this.lock),
      tokens: new HostTokens({ read: async () => this.tokenText, writePrivate: async (text) => void (this.tokenText = text) }, new InlineMutex(), async () => undefined),
      clock: this.clock,
      newId: () => `try-${(this.ids += 1)}`,
      listProcesses: async () => {
        assert.equal(this.lock.held, false, 'no process is listed under the lock');
        return this.listed;
      },
      hostOf: async (name) => this.hosts.get(name),
      timeText: (at) => `+${(at - START) / 60_000}min`,
    };
  }

  private send<Answer>(what: string, act: () => Promise<Answer>): Promise<Answer> {
    assert.equal(this.lock.held, false, 'no host is asked under the lock');
    this.sent.push(what);
    return act();
  }

  open(): ReturnType<typeof openInHost> {
    return openInHost(this.deps, WHO, 'tiles', PANE);
  }

  async held(): Promise<HostSession | undefined> {
    const read = await this.deps.panes.read();
    assert.equal(read.kind, 'read');
    return read.kind === 'read' ? read.sessions.get('alpha') : undefined;
  }

  tokens(): readonly HostToken[] {
    return parseHostTokens(this.tokenText ?? '') ?? [];
  }
}

const recorded = (pane: string, at: number): HostSession => ({ pane: { host: 'tiles', path: PATH, pane, at }, attempt: undefined });

describe('openInHost', () => {
  it('opens the pane, records it and keeps its token', async () => {
    const bench = new Bench();
    assert.deepEqual(await bench.open(), { kind: 'opened', pane: 'pane-1', notes: [] });
    assert.deepEqual(await bench.held(), recorded('pane-1', START));
    assert.deepEqual((await bench.world.panes()).map(({ title, argv }) => ({ title, argv })), [{ title: '[app] alpha', argv: ['node', 'launch'] }]);
    const [token, ...others] = bench.tokens();
    assert.deepEqual(others, []);
    assert.deepEqual({ ...token, token: '' }, { ...WHO, host: 'tiles', pane: 'pane-1', token: '' });
    assert.ok(token !== undefined && !((await bench.files.read(RECORD)) ?? '').includes(token.token), 'the record holds no token');
  });

  it('passes on that the focus was lost', async () => {
    const bench = new Bench({ open: async () => ({ kind: 'opened', pane: 'p', focusLost: true }) });
    assert.deepEqual(await bench.open(), { kind: 'opened', pane: 'p', focusLost: true, notes: [] });
  });

  it('notes the attempt before it sends, so a second opener stops and says since when the first one runs', async () => {
    let answer: (value: OpenAnswer) => void = () => undefined;
    let asked: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (asked = resolve));
    const bench = new Bench({
      open: () => {
        asked();
        return new Promise((resolve) => (answer = resolve));
      },
    });
    const first = bench.open();
    await reached;
    bench.clock.advance(60_000);
    assert.deepEqual(await bench.open(), {
      kind: 'refused',
      why: 'an open of it in the terminal host tiles has run since +0min, with no answer yet; it can be opened again after +10min',
    });
    answer({ kind: 'opened', pane: 'p-1' });
    assert.equal((await first).kind, 'opened');
    assert.deepEqual(bench.sent, ['open']);
    assert.deepEqual(await bench.held(), recorded('p-1', START + 60_000));
  });

  it('takes the attempt back after an open that opened nothing, so the next one is sent at once', async () => {
    const failing = new Bench({ open: async () => ({ kind: 'failed', why: 'no room' }) });
    assert.deepEqual(await failing.open(), { kind: 'failed', why: 'no room' });
    assert.equal(await failing.held(), undefined);
    assert.deepEqual(failing.tokens(), []);
    await failing.open();
    assert.deepEqual(failing.sent, ['open', 'open']);
    const unserved = new Bench({}, { serves: ['list'] });
    assert.deepEqual(await unserved.open(), { kind: 'failed', why: 'it does not serve open' });
    assert.equal(await unserved.held(), undefined);
  });

  it('leaves the attempt after no answer, and tries again after 10 minutes only with no launcher of the session and team', async () => {
    const answers: OpenAnswer[] = [{ kind: 'unanswered', why: 'it was stopped' }, { kind: 'opened', pane: 'p-2' }];
    const bench = new Bench({ open: async () => answers.shift() ?? { kind: 'failed', why: 'asked too often' } });
    assert.deepEqual(await bench.open(), { kind: 'unanswered', why: 'it was stopped', again: '+10min' });
    assert.deepEqual(await bench.held(), { pane: undefined, attempt: { id: 'try-1', host: 'tiles', path: PATH, at: START } });
    bench.clock.advance(HOST_OPEN_WAIT_MS - 1);
    assert.equal((await bench.open()).kind, 'refused');
    bench.clock.advance(1);
    for (const own of [launcher(41, 'alpha', 'app'), launcher(41, 'alpha')]) {
      bench.listed = [own];
      assert.deepEqual(await bench.open(), {
        kind: 'refused',
        why: 'it runs already, started by process 41, and which pane of the terminal host tiles it runs in is not known, as an open of it at +0min got no answer',
      });
    }
    bench.listed = [launcher(42, 'alpha', 'site'), launcher(43, 'bravo', 'app')];
    assert.deepEqual(await bench.open(), {
      kind: 'opened',
      pane: 'p-2',
      notes: ['an open of it in the terminal host tiles at +0min got no answer, so a pane of it may still stand there'],
    });
    assert.deepEqual(bench.sent, ['open', 'open']);
    assert.deepEqual(await bench.held(), recorded('p-2', START + HOST_OPEN_WAIT_MS));
  });

  it('refuses a session that runs in its recorded pane', async () => {
    const bench = new Bench();
    await bench.open();
    bench.clock.advance(HOST_OPEN_WAIT_MS * 6);
    bench.listed = [launcher(41, 'alpha', 'app')];
    assert.deepEqual(await bench.open(), { kind: 'refused', why: 'it runs already, started by process 41, in pane pane-1 of the terminal host tiles' });
    assert.deepEqual(bench.sent, ['open']);
  });

  it('refuses a pane that was just opened and has started nothing yet', async () => {
    const bench = new Bench();
    await bench.open();
    bench.clock.advance(HOST_OPEN_WAIT_MS - 1);
    const refused = await bench.open();
    assert.deepEqual(refused, {
      kind: 'refused',
      why: 'pane pane-1 of the terminal host tiles opened for it at +0min, and it has not started there yet; it can be opened again after +10min',
    });
  });

  it('opens again after a restart of the computer: the new pane first, then the old one closed by the old record', async () => {
    const bench = new Bench();
    await bench.open();
    bench.clock.advance(HOST_OPEN_WAIT_MS);
    assert.deepEqual(await bench.open(), { kind: 'opened', pane: 'pane-2', notes: [] });
    assert.deepEqual(bench.sent, ['open', 'open', 'close pane-1']);
    assert.deepEqual(await bench.held(), recorded('pane-2', START + HOST_OPEN_WAIT_MS));
    assert.deepEqual(bench.tokens().map(({ pane }) => pane), ['pane-2']);
  });

  it('keeps the new pane and names the old one when its close fails', async () => {
    const bench = new Bench({ close: async () => ({ kind: 'failed', why: 'busy' }) });
    await bench.open();
    bench.clock.advance(HOST_OPEN_WAIT_MS);
    assert.deepEqual(await bench.open(), {
      kind: 'opened',
      pane: 'pane-2',
      notes: ['its earlier pane pane-1 of the terminal host tiles was not closed and may still stand there: busy'],
    });
    assert.deepEqual(await bench.held(), recorded('pane-2', START + HOST_OPEN_WAIT_MS));
  });

  it('keeps the new pane when the close of the old one throws', async () => {
    const bench = new Bench({ close: () => Promise.reject(new Error('no such program')) });
    await bench.open();
    bench.clock.advance(HOST_OPEN_WAIT_MS);
    const opened = await bench.open();
    assert.deepEqual(opened.kind === 'opened' ? opened.notes : opened, [
      'its earlier pane pane-1 of the terminal host tiles was not closed and may still stand there: no such program',
    ]);
  });

  it('never closes the pane it just opened, whatever id the host gives it', async () => {
    const bench = new Bench({ open: async () => ({ kind: 'opened', pane: 'same' }) });
    await bench.open();
    bench.clock.advance(HOST_OPEN_WAIT_MS);
    assert.deepEqual(await bench.open(), { kind: 'opened', pane: 'same', notes: [] });
    assert.deepEqual(bench.sent, ['open', 'open']);
  });

  it('sends nothing to the old pane of a host pinned at another path now, or no longer', async () => {
    const bench = new Bench();
    await bench.open();
    const tiles = bench.hosts.get('tiles');
    assert.ok(tiles !== undefined);
    bench.hosts.set('tiles', { ...tiles, path: '/opt/other/host' });
    bench.clock.advance(HOST_OPEN_WAIT_MS);
    const moved = await bench.open();
    assert.deepEqual(moved.kind === 'opened' ? moved.notes : moved, [
      'its earlier pane pane-1 of the terminal host tiles was not closed and may still stand there: terminalHosts now pins tiles at another path than the one the pane was opened through',
    ]);
    bench.hosts.delete('tiles');
    bench.hosts.set('other', { ...tiles, path: '/opt/other/host' });
    bench.clock.advance(HOST_OPEN_WAIT_MS);
    const gone = await openInHost(bench.deps, WHO, 'other', PANE);
    assert.deepEqual(gone.kind === 'opened' ? gone.notes : gone, [
      'its earlier pane pane-2 of the terminal host tiles was not closed and may still stand there: terminalHosts no longer pins tiles',
    ]);
    assert.deepEqual(bench.sent, ['open', 'open', 'open']);
  });

  it('sends nothing when the record does not read, its lock is held or the processes cannot be listed', async () => {
    const broken = new Bench();
    await broken.files.write(RECORD, 'half a rec');
    assert.deepEqual(await broken.open(), { kind: 'refused', why: `${RECORD} is not a record of host panes teamrig can read` });
    const unlisted = new Bench();
    unlisted.listed = undefined;
    assert.deepEqual(await unlisted.open(), { kind: 'refused', why: "this computer's processes could not be listed, so whether it runs already is not known" });
    const locked = new Bench();
    const refused = await openInHost({ ...locked.deps, panes: new HostPanes(RECORD, locked.files, new BusyMutex()) }, WHO, 'tiles', PANE);
    assert.equal(refused.kind, 'refused');
    assert.match(refused.kind === 'refused' ? refused.why : '', /held by another process/);
    assert.deepEqual([...broken.sent, ...unlisted.sent, ...locked.sent], []);
  });

  it('refuses a host that is not pinned', async () => {
    const bench = new Bench();
    assert.deepEqual(await openInHost(bench.deps, WHO, 'other', PANE), { kind: 'refused', why: 'terminalHosts pins no host named other' });
  });

  it('takes a pane id it cannot keep for no answer, and says nothing of it', async () => {
    const ids: readonly ((request: PaneOpen) => string)[] = [
      () => 'p\u001b[2J',
      () => 'p\n',
      () => 'p\u202e',
      () => 'x'.repeat(201),
      ({ wakeToken }) => wakeToken,
      ({ wakeToken }) => `pane-${wakeToken}-1`,
    ];
    for (const idOf of ids) {
      const bench = new Bench({ open: async (request) => ({ kind: 'opened', pane: idOf(request) }) });
      assert.deepEqual(await bench.open(), {
        kind: 'unanswered',
        why: 'it answered a pane id teamrig does not keep: one is up to 200 characters, with no control character and without the wake token',
        again: '+10min',
      });
      assert.equal((await bench.held())?.attempt?.id, 'try-1');
      assert.deepEqual(bench.tokens(), []);
    }
  });

  it('says that an opened pane was not recorded, or its token not kept', async () => {
    const files = new FaultyFiles(new MemoryFiles());
    const bench = new Bench({
      open: async () => {
        files.fail('write', RECORD, systemError('ENOSPC'));
        return { kind: 'opened', pane: 'p-1' };
      },
    });
    const unrecorded = await openInHost({ ...bench.deps, panes: new HostPanes(RECORD, files, new InlineMutex()) }, WHO, 'tiles', PANE);
    assert.match(unrecorded.kind === 'opened' ? unrecorded.notes.join() : unrecorded.kind, /^pane p-1 of the terminal host tiles was not recorded, so teamrig can neither focus nor close it: /);
    assert.deepEqual(bench.tokens(), []);
    const broken = new Bench();
    broken.tokenText = 'wake-secret';
    const kept = await broken.open();
    assert.deepEqual(kept.kind === 'opened' ? kept.notes : kept, ["its wake token was not kept: teamrig's file of wake tokens is not one it can read"]);
    assert.deepEqual(await broken.held(), recorded('pane-1', START));
  });
});

describe('hostStandingOf', () => {
  it('lists no process for a session the record does not hold', async () => {
    const bench = new Bench();
    bench.listed = undefined;
    assert.deepEqual(await hostStandingOf(bench.deps, WHO), { kind: 'none' });
  });

  it('refuses while the session runs or opens in a host, and gives back what ended', async () => {
    const bench = new Bench();
    await bench.open();
    assert.equal((await hostStandingOf(bench.deps, WHO)).kind, 'refused');
    bench.clock.advance(HOST_OPEN_WAIT_MS);
    assert.deepEqual(await hostStandingOf(bench.deps, WHO), { kind: 'ended', session: recorded('pane-1', START) });
    bench.listed = [launcher(41, 'alpha', 'app')];
    assert.equal((await hostStandingOf(bench.deps, WHO)).kind, 'refused');
  });

  it('refuses on a record that does not read', async () => {
    const bench = new Bench();
    await bench.files.write(RECORD, '[]');
    assert.equal((await hostStandingOf(bench.deps, WHO)).kind, 'refused');
  });
});

describe('endHosted', () => {
  it('ends the entry, its token and its pane', async () => {
    const bench = new Bench();
    await bench.open();
    assert.deepEqual(await endHosted(bench.deps, WHO, recorded('pane-1', START)), []);
    assert.equal(await bench.held(), undefined);
    assert.deepEqual(bench.tokens(), []);
    assert.deepEqual((await bench.world.panes()), []);
  });

  it('leaves the entry another open wrote meanwhile', async () => {
    const bench = new Bench();
    await bench.open();
    await endHosted(bench.deps, WHO, recorded('pane-0', START));
    assert.deepEqual(await bench.held(), recorded('pane-1', START));
    assert.deepEqual(bench.tokens().map(({ pane }) => pane), ['pane-1']);
  });

  it('ends the entry and says so when the token stays or the pane does', async () => {
    const bench = new Bench({ close: async () => ({ kind: 'unserved' }) });
    await bench.open();
    bench.tokenText = 'wake-secret';
    assert.deepEqual(await endHosted(bench.deps, WHO, recorded('pane-1', START)), [
      "its wake token was not removed: teamrig's file of wake tokens is not one it can read",
      'its earlier pane pane-1 of the terminal host tiles was not closed and may still stand there: the host closes no pane',
    ]);
    assert.equal(await bench.held(), undefined);
  });
});

describe('closeHosted', () => {
  const attempt = { id: 'try-0', host: 'tiles', path: PATH, at: START };

  it('closes the pane and keeps the note of an open that may still answer, so the next open waits for it', async () => {
    const bench = new Bench();
    await bench.open();
    const held: HostSession = { ...recorded('pane-1', START), attempt };
    await bench.deps.panes.change('alpha', async () => held);
    assert.deepEqual(await closeHosted(bench.deps, WHO, held), [
      'an open of it in the terminal host tiles at +0min got no answer, so a pane of it may still stand there; it can be opened again after +10min',
    ]);
    assert.deepEqual([await bench.held(), (await bench.world.panes())], [{ pane: undefined, attempt }, []]);
    assert.equal((await bench.open()).kind, 'refused');
  });

  it('ends the note too once the wait is over', async () => {
    const bench = new Bench();
    const held: HostSession = { pane: undefined, attempt };
    await bench.deps.panes.change('alpha', async () => held);
    bench.clock.advance(HOST_OPEN_WAIT_MS);
    assert.equal((await closeHosted(bench.deps, WHO, held)).length, 1);
    assert.equal(await bench.held(), undefined);
  });
});

describe('recordedHost', () => {
  it('reaches a host only while it is pinned at the path the pane was opened through', async () => {
    const bench = new Bench();
    const pane = { host: 'tiles', path: PATH, pane: 'pane-1', at: START };
    assert.equal((await recordedHost(bench.deps, pane)).kind, 'reached');
    assert.equal((await recordedHost(bench.deps, { ...pane, path: '/opt/other/host' })).kind, 'unreached');
    assert.equal((await recordedHost(bench.deps, { ...pane, host: 'gone' })).kind, 'unreached');
  });
});
