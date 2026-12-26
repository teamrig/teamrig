import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setImmediate as nextLoop } from 'node:timers/promises';
import type { Files } from '../core/files.ts';
import type { HostAsk } from '../ports/host/driver.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeHostDriver } from '../testing/fake-host-driver.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { AskLog } from './ask-log.ts';
import { EventLog } from './event-log.ts';
import { HeldSession, MAX_WAITING_TURNS } from './held-session.ts';
import type { HeadlessEvent, MessageFact } from './records.ts';
import { SessionList, type OwnedSession } from './session-list.ts';

const EVENTS = 'state/headless/events';
const ARCHIVE = 'state/archive';
const DEV: OwnedSession = {
  id: 'dev',
  host: 'claude-code',
  start: {
    folder: 'C:/work/shop',
    name: undefined,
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
const PUSH: HostAsk = { id: 'a-1', kind: 'permission', text: 'git push with hunter2', options: [] };
const ALLOW = { ask: 'a-1', answer: { kind: 'allow' }, by: 'owner', where: 'app' } as const;

interface Held {
  readonly session: HeldSession;
  readonly driver: FakeHostDriver;
  readonly events: EventLog;
  readonly asks: AskLog;
  readonly list: SessionList;
  readonly problems: string[];
}

/** The `dev` session over `files`; a second one over the same files is held by a restarted runner. */
function held(files: Files = new MemoryFiles(), owned = DEV, driver: FakeHostDriver = new FakeHostDriver()): Held {
  const problems: string[] = [];
  const redact = (text: string): string => text.replaceAll('hunter2', '[hidden]');
  const shared = { files, clock: new FakeClock('2030-01-01T10:00:00Z'), mutex: new InlineMutex(), redact };
  const events = new EventLog({ ...shared, announce: () => undefined }, { folder: EVENTS, archive: ARCHIVE }, owned.id);
  const asks = new AskLog(shared, { live: 'state/headless/asks.jsonl', archive: ARCHIVE });
  const list = new SessionList(files, 'state/headless/sessions.json');
  const program = (): Promise<never> => Promise.reject(new Error('the fake driver starts no program'));
  const session = new HeldSession({ events, asks, list, driver, program, report: (problem) => problems.push(problem) }, owned);
  return { session, driver, events, asks, list, problems };
}

function message(text: string): MessageFact {
  return { kind: 'message', from: 'owner', text, wake: false };
}

function wake(text: string): MessageFact {
  return { kind: 'message', from: 'teamrig', text, wake: true };
}

/** Lets every step in line run: files, lock and driver are in memory, so none outlives one turn of the event loop. */
async function settled(): Promise<void> {
  await nextLoop();
}

/** An event in a few words, as the specs compare them. */
function said(event: HeadlessEvent): string {
  switch (event.kind) {
    case 'message':
    case 'answer':
      return `${event.kind} ${event.text}`;
    case 'needs-user':
      return `needs-user ${event.ask}`;
    case 'answered':
      return `answered ${event.ask} ${event.closing.outcome}`;
    case 'turn-end':
      return `turn-end ${event.result}${event.unsent ? ' unsent' : ''}`;
    case 'state':
      return [event.state, ...event.took].join(' ');
  }
}

async function story({ events }: Held): Promise<string[]> {
  return (await events.after(0)).map(said);
}

async function opened(of: Held = held()): Promise<Held> {
  assert.equal(await of.session.open(), undefined);
  await settled();
  return of;
}

describe('HeldSession: turns', () => {
  it('sends a message as a turn, and records it, the answer and the end', async () => {
    const dev = await opened();
    assert.deepEqual(await dev.session.message(message('fix the test')), { kind: 'taken', seq: 3 });
    await settled();
    dev.driver.latest.completes('fixed');
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['fix the test']);
    assert.deepEqual(await story(dev), ['started', 'idle', 'message fix the test', 'working 3', 'answer fixed', 'turn-end completed', 'idle']);
  });

  it('keeps the messages of a running turn waiting, and sends them one a turn in order', async () => {
    const dev = await opened();
    await Promise.all(['one', 'two', 'three'].map((text) => dev.session.message(message(text))));
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['one']);
    dev.driver.latest.completes('1');
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['one', 'two']);
    dev.driver.latest.completes('2');
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['one', 'two', 'three']);
  });

  it('makes one turn of the wakes that wait, on the newest one, before the message sent between them', async () => {
    const dev = await opened();
    await dev.session.message(message('one'));
    await settled();
    await dev.session.message(wake('wake 1'));
    await dev.session.message(message('two'));
    await dev.session.message(wake('wake 2'));
    dev.driver.latest.completes('1');
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['one', 'wake 2']);
    dev.driver.latest.completes('woken');
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['one', 'wake 2', 'two']);
  });

  it('refuses the message past the bound with the reason, and still takes a wake that joins one', async () => {
    const dev = await opened();
    await dev.session.message(message('running'));
    await settled();
    await dev.session.message(wake('wake'));
    for (let n = 1; n < MAX_WAITING_TURNS; n += 1) {
      assert.equal((await dev.session.message(message(`${n}`))).kind, 'taken');
    }
    const refused = await dev.session.message(message('one too many'));
    assert.equal(refused.kind, 'refused');
    assert.match(refused.kind === 'refused' ? refused.reason : '', /dev has 100 messages waiting/);
    assert.equal((await dev.session.message(wake('another wake'))).kind, 'taken');
    assert.equal((await story(dev)).includes('message one too many'), false);
  });

  it('hides a secret in what it stores, and sends the message as it was written', async () => {
    const dev = await opened();
    await dev.session.message(message('use hunter2'));
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['use hunter2']);
    assert.ok((await story(dev)).includes('message use [hidden]'));
  });

  it('gives back the message of a turn the host refused, and sends it again only at the next one', async () => {
    const dev = await opened();
    dev.driver.latest.delivery = { kind: 'refused', reason: 'the input is closed' };
    await dev.session.message(message('one'));
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['one']);
    assert.deepEqual((await dev.events.conversation()).waiting.map(({ text }) => text), ['one']);
    dev.driver.latest.delivery = { kind: 'delivered' };
    await dev.session.message(message('two'));
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['one', 'one']);
  });

  it('never sends again a message that may have reached the host: the turn fails and the program starts anew for the rest', async () => {
    const dev = await opened();
    const [first] = dev.driver.sessions;
    dev.driver.latest.delivery = { kind: 'unknown', reason: 'the pipe broke' };
    await Promise.all([dev.session.message(message('one')), dev.session.message(message('two'))]);
    await settled();
    assert.deepEqual(first?.sent, ['one']);
    assert.equal(dev.driver.sessions.length, 2);
    assert.deepEqual(dev.driver.latest.sent, ['two']);
    const failed = (await dev.events.after(0)).find((event) => event.kind === 'turn-end');
    assert.equal(failed?.kind === 'turn-end' ? failed.error : undefined, 'the pipe broke');
  });

  it('interrupts the turn that runs, and refuses with none', async () => {
    const dev = await opened();
    assert.equal((await dev.session.interrupt()).kind, 'refused');
    await dev.session.message(message('one'));
    await settled();
    assert.equal((await dev.session.interrupt()).kind, 'delivered');
    assert.equal(dev.driver.latest.interrupts, 1);
  });
});

describe('HeldSession: asks', () => {
  async function asking(files?: Files): Promise<Held> {
    const dev = await opened(held(files));
    await dev.session.message(message('push it'));
    await settled();
    dev.driver.latest.tell({ kind: 'ask', ask: PUSH });
    await settled();
    return dev;
  }

  it('records an ask and waits, then hands on the one answer and works again', async () => {
    const dev = await asking();
    assert.equal((await dev.asks.openAsks())[0]?.text, 'git push with [hidden]');
    assert.equal((await dev.session.answer(ALLOW)).kind, 'delivered');
    assert.equal((await dev.session.answer(ALLOW)).kind, 'refused');
    await settled();
    assert.deepEqual(dev.driver.latest.answers, [{ id: 'a-1', answer: { kind: 'allow' } }]);
    assert.deepEqual((await story(dev)).slice(-4), ['needs-user a-1', 'waiting', 'answered a-1 answered', 'working']);
  });

  it('refuses an answer the kind of ask does not take, and leaves the ask open', async () => {
    const dev = await asking();
    assert.equal((await dev.session.answer({ ...ALLOW, answer: { kind: 'text', text: 'yes' } })).kind, 'refused');
    assert.deepEqual(dev.driver.latest.answers, []);
    assert.equal((await dev.asks.openAsks()).length, 1);
  });

  it('takes an open ask as a running turn, and closes it as gone when the host takes it back or ends the turn', async () => {
    const dev = await asking();
    await dev.session.message(message('two'));
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['push it']);
    dev.driver.latest.tell({ kind: 'ask-gone', id: 'a-1' });
    dev.driver.latest.tell({ kind: 'ask', ask: { ...PUSH, id: 'a-2' } });
    dev.driver.latest.tell({ kind: 'turn-end', result: 'interrupted', usage: undefined });
    await settled();
    const told = await story(dev);
    assert.ok(told.includes('answered a-1 gone') && told.includes('answered a-2 gone'));
    assert.deepEqual(await dev.asks.openAsks(), []);
    assert.deepEqual(dev.driver.latest.sent, ['push it', 'two']);
  });

  it('hands on no answer it could not record, and stops the program', async () => {
    const files = new FaultyFiles(new MemoryFiles());
    const dev = await asking(files);
    files.fail('append', join(EVENTS, 'dev.jsonl'), systemError('ENOSPC'));
    await assert.rejects(dev.session.answer(ALLOW), /ENOSPC/);
    await settled();
    assert.deepEqual(dev.driver.latest.answers, []);
    assert.match(dev.problems[0] ?? '', /session dev: .*ENOSPC/);
    files.mend('append', join(EVENTS, 'dev.jsonl'));
    await dev.session.message(message('again'));
    await settled();
    assert.equal(dev.driver.sessions.length, 2);
    assert.deepEqual(dev.driver.latest.sent, ['again']);
  });
});

describe('HeldSession: starts and ends', () => {
  it('goes on after a restart in mid-turn: the conversation resumed, the turn failed, the ask lost, the waiting message sent once', async () => {
    const files = new MemoryFiles();
    const before = await opened(held(files));
    before.driver.latest.tell({ kind: 'started', conversation: 'c-1' });
    await before.session.message(message('one'));
    await settled();
    before.driver.latest.tell({ kind: 'ask', ask: PUSH });
    await before.session.message(message('two'));
    await settled();

    const [listed] = (await before.list.read()).sessions;
    const after = await opened(held(files, listed));
    assert.equal(after.driver.latest.start.resume, 'c-1');
    assert.deepEqual(after.driver.latest.sent, ['two']);
    assert.deepEqual((await story(after)).slice(-5), ['message two', 'answered a-1 lost', 'turn-end failed', 'started', 'working 7']);
    after.driver.latest.completes('2');
    await settled();
    assert.deepEqual(after.driver.latest.sent, ['two']);
  });

  it('starts a program that died in mid-turn again for the message that waits, and one that died idle at the next message', async () => {
    const dev = await opened();
    await Promise.all([dev.session.message(message('one')), dev.session.message(message('two'))]);
    await settled();
    dev.driver.latest.dies();
    await settled();
    assert.equal(dev.driver.sessions.length, 2);
    assert.deepEqual(dev.driver.latest.sent, ['two']);
    const failed = (await dev.events.after(0)).find((event) => event.kind === 'turn-end');
    assert.equal(failed?.kind === 'turn-end' ? failed.error : undefined, 'the AI CLI exited 3');
    dev.driver.latest.completes('2');
    await settled();
    dev.driver.latest.dies();
    await settled();
    assert.equal(dev.driver.sessions.length, 2);
    await dev.session.message(message('three'));
    await settled();
    assert.equal(dev.driver.sessions.length, 3);
    assert.deepEqual(dev.driver.latest.sent, ['three']);
  });

  it('says why it cannot start, keeps the message, and tries once more at the next one', async () => {
    const dev = held();
    dev.driver.refusal = 'no program';
    assert.equal(await dev.session.open(), 'no program');
    await dev.session.message(message('one'));
    await settled();
    assert.deepEqual(await story(dev), ['turn-end failed unsent', 'ended', 'message one', 'turn-end failed unsent']);
    dev.driver.refusal = undefined;
    await dev.session.message(message('two'));
    await settled();
    assert.deepEqual(dev.driver.latest.sent, ['one']);
  });

  it('ends the running turn as interrupted when it is closed, and takes no message after', async () => {
    const dev = await opened();
    await Promise.all([dev.session.message(message('one')), dev.session.message(message('two'))]);
    await settled();
    await dev.session.close();
    assert.deepEqual((await story(dev)).slice(-2), ['turn-end interrupted', 'ended']);
    assert.equal((await dev.session.message(message('three'))).kind, 'refused');
    await settled();
    assert.equal(dev.driver.sessions.length, 1);
  });

  it('leaves once the running turn ended, with the waiting messages kept for the successor', async () => {
    const files = new MemoryFiles();
    const dev = await opened(held(files));
    await dev.session.message(message('one'));
    await settled();
    let isGone = false;
    const leaving = dev.session.leave().then(() => {
      isGone = true;
    });
    await dev.session.message(message('two'));
    await settled();
    assert.equal(isGone, false);
    dev.driver.latest.completes('1');
    await leaving;
    assert.deepEqual(dev.driver.latest.sent, ['one']);
    assert.equal(dev.driver.sessions.length, 1);
    const successor = await opened(held(files));
    assert.deepEqual(successor.driver.latest.sent, ['two']);
  });

  it('leaves at once when it is closed in mid-turn, or was closed before, so it never holds up the hand-over', async () => {
    const dev = await opened();
    await dev.session.message(message('one'));
    await settled();
    let left = 0;
    const leave = (): void => {
      void dev.session.leave().then(() => {
        left += 1;
      });
    };
    leave();
    await settled();
    assert.equal(left, 0);
    await dev.session.close();
    await settled();
    assert.equal(left, 1);
    leave();
    await settled();
    assert.equal(left, 2);
  });
});
