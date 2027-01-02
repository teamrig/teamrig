import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FaultyFiles } from '../testing/faulty-files.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import {
  COLD_SEND_TAIL_BYTES,
  coldSendReason,
  decideColdSend,
  isCold,
  JsonlColdSendLog,
  RESEND_WINDOW_MS,
  sentMessageOf,
  type ColdSendFacts,
  type SentMessage,
} from './cold-send.ts';
import { hookEventOf } from '../testing/host.ts';

const LOG = join('/', 'state', 'cold-sends.jsonl');
const TAB = '0123abcd-0000-4000-8000-00000000000a';
const OTHER_TAB = '0123abcd-0000-4000-8000-00000000000b';
const NOW = new Date('2030-01-08T10:00:00Z');
const HOUR = 3_600_000;
const ownRun = (): boolean => true;

function factsAt(now: Date, overrides: Partial<ColdSendFacts> = {}): ColdSendFacts {
  return { hostSession: TAB, to: 'alpha', name: 'app-alpha', idleMs: 2 * HOUR, coldAfterMinutes: 60, now, command: 'teamrig', wakeNow: true, ...overrides };
}

describe('sentMessageOf', () => {
  const sent = (tool: string, input: unknown): SentMessage | undefined => sentMessageOf(hookEventOf({ tool_name: tool, tool_input: input }));

  it("reads a message call's receiver, without the [ref] its host adds, and its text", () => {
    assert.deepEqual(sent('SendMessage', { to: ' app-alpha ', message: 'CRITICAL: the API is down' }), { to: 'app-alpha', text: 'CRITICAL: the API is down' });
    assert.deepEqual(sent('SendMessage', { to: 'app-alpha [uds:4f2a]', message: 'x' }), { to: 'app-alpha', text: 'x' });
  });

  it('reads an empty text for a call that sends none', () => {
    assert.deepEqual(sent('SendMessage', { to: 'lead', notify_when_idle: true }), { to: 'lead', text: '' });
  });

  it('ignores other tools, calls naming no receiver and an event with no call', () => {
    assert.equal(sent('Bash', { to: 'app-alpha', message: 'x' }), undefined);
    assert.equal(sent('SendMessage', { to: ' ' }), undefined);
    assert.equal(sent('SendMessage', 'app-alpha'), undefined);
    assert.equal(sentMessageOf(hookEventOf({ tool_name: 'SendMessage' })), undefined);
    assert.equal(sentMessageOf(hookEventOf({ prompt: 'send it to app-alpha' })), undefined);
  });
});

describe('isCold', () => {
  it('counts a session idle the configured minutes or longer as cold', () => {
    assert.equal(isCold(60 * 60_000, 60), true);
    assert.equal(isCold(60 * 60_000 - 1, 60), false);
  });

  it('never counts a session as cold under 0 minutes', () => {
    assert.equal(isCold(100 * HOUR, 0), false);
  });
});

describe('decideColdSend', () => {
  it('sends to a warm session and writes nothing', async () => {
    const files = new MemoryFiles();
    const verdict = await decideColdSend(new JsonlColdSendLog(files, LOG), factsAt(NOW, { idleMs: 59 * 60_000 }), ownRun);
    assert.deepEqual(verdict, { kind: 'send' });
    assert.equal(await files.read(LOG), undefined);
  });

  it("holds a cold session's first send, then lets the tab's next send within the window go", async () => {
    const log = new JsonlColdSendLog(new MemoryFiles(), LOG);
    const first = await decideColdSend(log, factsAt(NOW), ownRun);
    assert.equal(first.kind, 'hold');
    const repeat = await decideColdSend(log, factsAt(new Date(NOW.getTime() + RESEND_WINDOW_MS)), ownRun);
    assert.deepEqual(repeat, { kind: 'send' });
  });

  it('holds again once the window has passed, and holds each tab and receiver on its own', async () => {
    const log = new JsonlColdSendLog(new MemoryFiles(), LOG);
    await decideColdSend(log, factsAt(NOW), ownRun);
    assert.equal((await decideColdSend(log, factsAt(new Date(NOW.getTime() + RESEND_WINDOW_MS + 1)), ownRun)).kind, 'hold');
    assert.equal((await decideColdSend(log, factsAt(NOW, { hostSession: OTHER_TAB }), ownRun)).kind, 'hold');
    assert.equal((await decideColdSend(log, factsAt(NOW, { to: 'bravo', name: 'app-bravo' }), ownRun)).kind, 'hold');
  });

  it('sends when the hold log cannot be read or written, so no message is held for good', async () => {
    const unreadable = new FaultyFiles(new MemoryFiles()).fail('readTail', LOG, new Error('disk gone'));
    assert.deepEqual(await decideColdSend(new JsonlColdSendLog(unreadable, LOG), factsAt(NOW), ownRun), { kind: 'send' });
    const unwritable = new FaultyFiles(new MemoryFiles()).fail('append', LOG, new Error('disk full'));
    assert.deepEqual(await decideColdSend(new JsonlColdSendLog(unwritable, LOG), factsAt(NOW), ownRun), { kind: 'send' });
  });

  it('records no hold in a run that may not act once, so the run that may still holds the send (T7732)', async () => {
    const files = new MemoryFiles();
    const log = new JsonlColdSendLog(files, LOG);
    let asked = 0;
    const servedRun = (): boolean => {
      asked += 1;
      return false;
    };
    assert.deepEqual(await decideColdSend(log, factsAt(NOW), servedRun), { kind: 'send' });
    assert.equal(asked, 1);
    assert.equal(await files.read(LOG), undefined);
    assert.equal((await decideColdSend(log, factsAt(NOW), ownRun)).kind, 'hold');
    assert.deepEqual(await decideColdSend(log, factsAt(NOW), servedRun), { kind: 'send' });
    assert.equal(asked, 1, 'a resend records nothing, so nothing is asked');
  });
});

describe('JsonlColdSendLog', () => {
  it('skips damaged lines and reads only the tail of a long log', async () => {
    const files = new MemoryFiles({ [LOG]: `not json\n${'x'.repeat(COLD_SEND_TAIL_BYTES)}\n` });
    const log = new JsonlColdSendLog(files, LOG);
    assert.equal(await log.heldSince(TAB, 'alpha', new Date(0)), false);
    await log.record(TAB, 'alpha', NOW);
    assert.equal(await log.heldSince(TAB, 'alpha', NOW), true);
    assert.equal(await log.heldSince(TAB, 'alpha', new Date(NOW.getTime() + 1)), false);
  });

  it('writes a hold as the very line every installed teamrig reads (T4762)', async () => {
    const files = new MemoryFiles();
    await new JsonlColdSendLog(files, LOG).record(TAB, 'alpha', NOW);
    assert.equal(files.get(LOG), `{"v":1,"claudeSession":"${TAB}","to":"alpha","at":"${NOW.toISOString()}"}\n`);
  });

  it('counts a hold a later teamrig wrote, naming the tab hostSession (T4762)', async () => {
    const files = new MemoryFiles({ [LOG]: `{"v":2,"hostSession":"${TAB}","to":"alpha","at":"${NOW.toISOString()}"}\n` });
    const log = new JsonlColdSendLog(files, LOG);
    assert.equal(await log.heldSince(TAB, 'alpha', NOW), true);
    assert.equal(await log.heldSince(OTHER_TAB, 'alpha', NOW), false);
  });
});

describe('the hold note', () => {
  it('names the idle time, the waking inbox line and the resend window kept for a live back-and-forth, with wakes on', () => {
    const reason = coldSendReason(factsAt(NOW, { idleMs: 94 * 60_000 + 59_000 }));
    assert.match(reason, /^Held once: app-alpha has been idle 94 min, so this message would wake it cold/);
    assert.ok(reason.includes('Write it as one inbox line instead: teamrig inbox add --to alpha --text "...", with --wake now if it must act now'));
    assert.ok(reason.endsWith('Only for a live back-and-forth, send it again: a send to it within 15 min goes through.'));
  });

  it('names the plain inbox line and has a must-go message carry every ask, with wakes off', () => {
    const reason = coldSendReason(factsAt(NOW, { wakeNow: false }));
    assert.ok(reason.includes('write one inbox line instead: teamrig inbox add --to alpha --text "...". '));
    assert.ok(reason.endsWith('put every ask you have for app-alpha in this one message and send it again: a send to it within 15 min goes through.'));
    assert.doesNotMatch(reason, /--wake/);
  });
});
