import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CHAT } from '../config/defaults.ts';
import type { ChatCapsConfig, ChatConfig } from '../config/types.ts';
import type { SecretPattern } from '../core/secret-patterns.ts';
import { SecretScanner } from '../core/secrets.ts';
import { TimeZone } from '../core/zone.ts';
import { FakeChat } from '../testing/fake-chat.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { NoticeKind } from './kind.ts';
import type { NoticeInput } from './notice.ts';
import { isOutboxState, MAX_DIGEST_TEXT, type OutboxState } from './outbox.ts';
import { ChatNotices, connectorsFor, type ChatNoticeDeps } from './service.ts';
import { startChats } from './start.ts';
import { NOTICE_TABLE_KEEP_DAYS, noticeTablePath, readNoticeRows } from './table.ts';

/** #2473 slice 1: who sends, where each kind goes, the caps and digests, and what a connector's answer leads to. */
const ZONE = TimeZone.of('America/New_York');
assert.ok(ZONE !== undefined);
const DIR = '/state/chat';
const MINUTE = 60_000;

function world(over: { notices?: ChatConfig['notices']; caps?: Partial<ChatCapsConfig>; connectors?: string[] } = {}) {
  const clock = new FakeClock('2026-11-30T22:05:00Z');
  const files = new MemoryFiles({}, clock);
  const chats = Object.fromEntries((over.connectors ?? ['phone']).map((id) => [id, new FakeChat()]));
  const told: string[] = [];
  const deps: ChatNoticeDeps = {
    files,
    lock: new InlineMutex(),
    clock,
    dir: DIR,
    caps: { ...DEFAULT_CHAT.caps, ...over.caps },
    notices: over.notices ?? {},
    connectors: chats,
    tellLead: (line) => {
      told.push(line);
      return Promise.resolve();
    },
    scanner: new SecretScanner(),
    hostNames: [],
    zone: ZONE ?? assert.fail(),
    aliases: {},
    leadName: 'lead',
    leadId: 's-lead',
    team: 'shop',
  };
  const chat = (id = 'phone'): FakeChat => chats[id] ?? assert.fail(id);
  return { clock, files, chat, told, deps, service: new ChatNotices(deps) };
}

async function outboxOf(files: MemoryFiles): Promise<OutboxState> {
  const parsed: unknown = JSON.parse((await files.read(`${DIR}/outbox.json`)) ?? '{}');
  assert.ok(isOutboxState(parsed), 'the outbox reads whole');
  return parsed;
}

function notice(kind: NoticeKind, fields: NoticeInput['fields'] = {}): NoticeInput {
  return { kind, team: 'shop', task: 'T4', fields };
}

const BLOCKER = notice('blocker', { title: 'CI red' });
const DECISION = notice('decision', { question: 'Ship it?' });
const PAGE: NoticeInput = { kind: 'page', team: 'shop', fields: { source: 'github', hours: 24 } };

describe('who sends a chat notice (#2473 D1)', () => {
  it("refuses a worker, so it reaches the user through its leader; the team's lead and the alert jobs send", async () => {
    const { service, chat, told } = world();
    const refused = await service.raise('worker', BLOCKER);
    assert.equal(refused.kind, 'refused');
    assert.match(refused.kind === 'refused' ? refused.reason : '', /a worker reaches the user through its leader/);
    assert.equal(told.length, 1, 'the lead hears of it once');
    assert.equal((await service.raise('lead', BLOCKER)).kind, 'queued');
    assert.equal((await service.raise('alerts', PAGE)).kind, 'queued');
    assert.equal(chat().sent.length, 2);
  });

  it("refuses a sender a kind of the other's, and says nothing to the lead when no connector takes the kind", async () => {
    const { service, chat, told } = world({ notices: { blocker: ['phone'], page: ['phone'] } });
    assert.equal((await service.raise('alerts', BLOCKER)).kind, 'refused');
    assert.equal((await service.raise('lead', PAGE)).kind, 'refused');
    assert.equal(chat().attempts.length, 0);
    assert.equal(told.length, 2);
    assert.equal((await service.raise('worker', DECISION)).kind, 'unrouted');
    assert.equal(told.length, 2);
  });

  it('reads the sender from the kind each time a message is made, and stores none', async () => {
    const { service, files, chat } = world({ caps: { perSenderPerHour: 1 } });
    await service.raise('lead', BLOCKER);
    await service.raise('alerts', PAGE);
    await service.raise('lead', BLOCKER);
    assert.deepEqual(chat().texts().map((text) => text.split(' · ')[1]), ['lead', 'alerts'], 'each sender has its own cap');
    assert.deepEqual((await outboxOf(files)).pending.map((item) => [Object.keys(item).sort(), Object.keys(item.notice).sort()]), [[['connectors', 'notice'], ['at', 'id', 'kind', 'line', 'task', 'team']]]);
    assert.deepEqual((await readNoticeRows(files, DIR)).map((row) => row.session), ['s-lead', 'alerts']);
  });
});

describe('where each kind goes (#2473 option C)', () => {
  it('sends each notice to each connector its kind names and to no other', async () => {
    const { service, chat } = world({ connectors: ['phone', 'desk'], notices: { blocker: ['phone', 'desk'], decision: ['desk'] } });
    await service.raise('lead', BLOCKER);
    await service.raise('lead', DECISION);
    assert.equal(chat('phone').sent.length, 1);
    assert.equal(chat('desk').sent.length, 2);
    assert.equal((await service.raise('lead', notice('answer', { text: 'yes' }))).kind, 'unrouted');
  });

  it('sends every kind to the one chat connector when the map is empty, and none with two and no map', () => {
    assert.deepEqual(connectorsFor('meeting', {}, ['phone']), ['phone']);
    assert.deepEqual(connectorsFor('meeting', {}, ['phone', 'desk']), []);
    assert.deepEqual(connectorsFor('blocker', { blocker: ['gone', 'phone'] }, ['phone']), ['phone']);
  });

  it('refuses a notice whose text fails the check, tells the lead, and sends nothing', async () => {
    const { deps, chat, told } = world();
    // A scanner whose redaction misses what its check finds: the check after the redaction holds the notice.
    const leaky = new (class extends SecretScanner {
      override redact(text: string): string {
        return text;
      }
    })(['zebra']);
    const strict = new ChatNotices({ ...deps, scanner: leaky });
    assert.equal((await strict.raise('lead', notice('answer', { text: 'a zebra' }))).kind, 'refused');
    assert.equal(chat().sent.length, 0);
    assert.equal(told.length, 1);
    assert.ok(!(told[0] ?? '').includes('zebra'));
  });
});

describe('caps and digests (#2473 rule 7)', () => {
  it('sends urgent kinds one by one at once, and folds the rest into one digest per sender per window', async () => {
    const { service, chat, clock } = world();
    await service.raise('lead', DECISION);
    await service.raise('lead', BLOCKER);
    await service.raise('lead', BLOCKER);
    await service.raise('lead', notice('decision', { question: 'And then?' }));
    await service.raise('lead', notice('answer', { text: 'done' }));
    assert.equal(chat().sent.length, 3, 'the first decision, then each blocker');
    clock.advance(9 * MINUTE);
    await service.flush();
    assert.equal(chat().sent.length, 3, 'the digest waits out its window');
    clock.advance(MINUTE);
    await service.flush();
    assert.equal(chat().sent.length, 4);
    assert.match(chat().texts()[3] ?? '', /^shop · lead · 2 notices · 17:15 EST\nN4 · T4 · Decision needed: And then\?\nN5 · T4 · Answer: done$/);
  });

  it('holds and counts notices past the sender cap, and sends them once the hour has room', async () => {
    const { service, chat, clock, files } = world({ caps: { perSenderPerHour: 2, treePerHour: 2 } });
    for (let index = 0; index < 4; index += 1) {
      await service.raise('lead', BLOCKER);
    }
    assert.equal(chat().sent.length, 2);
    const outbox = await outboxOf(files);
    assert.deepEqual(outbox.held, { 'shop/lead': 2 });
    assert.equal(outbox.pending.length, 2, 'held, never dropped');
    clock.advance(60 * MINUTE + 1);
    await service.flush();
    assert.equal(chat().sent.length, 4);
  });

  it('bounds a digest to one app message, and leaves the rest pending and counted until the next window', async () => {
    const { service, chat, clock, files } = world({ caps: { perSenderPerHour: 100, treePerHour: 100 } });
    const long = notice('decision', { question: 'Ship the chat slice today? '.repeat(22).trim() });
    for (let index = 0; index < 20; index += 1) {
      await service.raise('lead', long);
    }
    assert.equal(chat().sent.length, 1, 'the first went alone, the rest wait for the window');
    let windows = 0;
    while (chat().sent.length < 50 && windows < 10) {
      clock.advance(10 * MINUTE);
      await service.flush();
      windows += 1;
      const outbox = await outboxOf(files);
      assert.equal(outbox.held['shop/lead'] ?? 0, outbox.pending.length, 'every notice left is held and counted');
      if (outbox.pending.length === 0) {
        break;
      }
    }
    const digests = chat().texts().slice(1);
    assert.ok(digests.length > 1, 'more than one window');
    for (const text of digests) {
      assert.ok(text.length <= MAX_DIGEST_TEXT, `a digest of ${text.length} characters`);
    }
    const carried = digests.reduce((sum, text) => sum + (text.split('\n').length - 1), 0);
    assert.equal(carried, 19, 'none dropped');
  });
});

describe("a connector's answer (#2473)", () => {
  it('waits out retry-after, then sends; reports refused and failed once and never sends them again', async () => {
    const { service, chat, clock, told } = world();
    chat().answersNext({ kind: 'retry-after', seconds: 30 });
    await service.raise('lead', BLOCKER);
    assert.equal(chat().sent.length, 0);
    clock.advance(29_000);
    await service.flush();
    assert.equal(chat().sent.length, 0);
    clock.advance(1_000);
    await service.flush();
    assert.equal(chat().sent.length, 1);
    chat().answersNext({ kind: 'refused', reason: 'chat not found', marks: false }, { kind: 'failed', reason: 'timeout' });
    await service.raise('lead', BLOCKER);
    await service.raise('lead', BLOCKER);
    clock.advance(60 * MINUTE);
    await service.flush();
    await service.flush();
    assert.equal(chat().sent.length, 1);
    assert.deepEqual(told, [
      'chat connector phone did not take N2 (refused: chat not found); it is not sent again',
      'chat connector phone did not take N3 (failed: timeout); it is not sent again',
    ]);
  });

  it('reports a connector still asking to wait after its tries as failed, once', async () => {
    const { service, chat, clock, told } = world();
    chat().answersNext({ kind: 'retry-after', seconds: 1 }, { kind: 'retry-after', seconds: 1 }, { kind: 'retry-after', seconds: 1 });
    await service.raise('lead', BLOCKER);
    for (let index = 0; index < 5; index += 1) {
      clock.advance(1_000);
      await service.flush();
    }
    assert.equal(chat().sent.length, 0);
    assert.deepEqual(told, ['chat connector phone did not take N1 (still asked to wait after 3 tries); it is not sent again']);
  });

  it('reports an unknown send once and never sends it again, as it may have arrived', async () => {
    const { service, chat, clock, told } = world();
    chat().answersNext({ kind: 'unknown', reason: 'timed out after the request left' });
    await service.raise('lead', BLOCKER);
    clock.advance(60 * MINUTE);
    await service.flush();
    await service.flush();
    assert.equal(chat().attempts.length, 1, 'no resend');
    assert.equal(chat().sent.length, 0);
    assert.deepEqual(told, ['chat connector phone got no answer for N1 (timed out after the request left); it may have arrived, so it is not sent again']);
  });

  it('resends a body whose marks the app refused once as plain text, and no more', async () => {
    const { service, chat, told } = world();
    chat().answersNext({ kind: 'refused', reason: 'bad entities', marks: true });
    await service.raise('lead', BLOCKER);
    assert.equal(chat().attempts.length, 2);
    const [marked, plain] = chat().attempts;
    assert.ok((marked?.marks.length ?? 0) > 0);
    assert.deepEqual(plain, { text: marked?.text, marks: [] }, 'the same text, no marks');
    assert.equal(chat().sent.length, 1);
    assert.deepEqual(told, ['chat connector phone sent N1 without its formatting, which the app refused']);
    told.length = 0;
    chat().answersNext({ kind: 'refused', reason: 'bad entities', marks: true }, { kind: 'refused', reason: 'bad entities', marks: true });
    await service.raise('lead', BLOCKER);
    await service.flush();
    assert.equal(chat().attempts.length, 4, 'one plain resend, then none');
    assert.deepEqual(told, ['chat connector phone did not take N2 (refused: bad entities); it is not sent again']);
    chat().answersNext({ kind: 'refused', reason: 'chat not found', marks: false });
    await service.raise('lead', BLOCKER);
    assert.equal(chat().attempts.length, 5, 'a refusal of anything but the marks is not resent');
  });

  it('tells the lead once of a send whose connector had to drop some formatting, and records it as sent', async () => {
    const { service, chat, told, files } = world();
    chat().answersNext({ kind: 'sent', messageIds: ['7', '8'], unformatted: true }, { kind: 'sent', messageIds: ['9'], unformatted: false });
    await service.raise('lead', BLOCKER);
    await service.flush();
    assert.equal(chat().attempts.length, 1, 'it arrived, so it is not sent again');
    assert.deepEqual(told, ['chat connector phone sent N1 without its formatting, which the app refused']);
    assert.deepEqual((await readNoticeRows(files, DIR)).map((row) => row.messages), [['7', '8']]);
    await service.raise('lead', BLOCKER);
    assert.equal(told.length, 1, 'a send that kept its formatting tells nothing');
  });

  it('holds a message the check finds unsafe just before it goes, and reports it', async () => {
    const { deps, chat, told } = world();
    // A scanner that passes the notice when it is built and finds a secret when the message is about to go.
    let reads = 0;
    const late = new (class extends SecretScanner {
      override find(text: string): SecretPattern | undefined {
        return text.includes('\n') && (reads += 1) > 1 ? { id: 'late', description: 'late find', pattern: /late/u } : undefined;
      }
    })();
    const service = new ChatNotices({ ...deps, scanner: late });
    await service.raise('lead', BLOCKER);
    assert.equal(chat().attempts.length, 0);
    assert.equal(told.length, 1);
    assert.match(told[0] ?? '', /^chat connector phone did not take N1 \(failed: held before sending: the message holds a secret shape \(late find\)\)/);
  });

  it('fails closed and tells the lead when the redaction throws', async () => {
    const { deps, chat, told } = world();
    const broken = new (class extends SecretScanner {
      override redact(): string {
        throw new Error('scanner down');
      }
    });
    const result = await new ChatNotices({ ...deps, scanner: broken }).raise('lead', notice('answer', { text: 'done' }));
    assert.equal(result.kind, 'refused');
    assert.equal(chat().attempts.length, 0);
    assert.deepEqual(told, ['chat notice not sent: a answer notice: its redaction or check failed']);
  });
});

describe('an outbox entry teamrig did not write (#2806)', () => {
  /** One entry as a hand would write it into the outbox, sent by the next flush. */
  async function flushed(entry: { notice?: object; item?: object; line?: readonly object[] } = {}) {
    const at = world();
    const page = { id: 1, kind: 'page', team: 'shop', at: at.clock.now(), line: entry.line ?? [{ text: 'Outside failure: github' }], ...entry.notice };
    await at.files.write(`${DIR}/outbox.json`, JSON.stringify({ v: 1, nextId: 2, pending: [{ notice: page, connectors: ['phone'], ...entry.item }], deliveries: [], made: [], lastDigest: {}, held: {} }));
    await at.service.flush();
    await at.service.flush();
    return { attempts: at.chat().attempts.length, told: at.told, outbox: await outboxOf(at.files) };
  }

  it("is not sent when it puts the lead's name on a kind that is not the lead's: dropped, told once, never retried", async () => {
    // Whole in the shape that stored a sender too, so this spec shows a send that did not check it.
    const forged = await flushed({ notice: { session: 'lead' }, item: { sessionId: 's-lead' } });
    assert.equal(forged.attempts, 0);
    assert.deepEqual(forged.told, ['chat connector phone did not take N1 (failed: held before sending: its outbox entry names a sender, which teamrig never writes there); it is not sent again']);
    assert.deepEqual([forged.outbox.pending, forged.outbox.deliveries], [[], []]);
  });

  it('is not sent when it names a sender on the notice alone, or is of another team', async () => {
    for (const [entry, why] of [
      [{ notice: { session: 'alerts' } }, /names a sender/],
      [{ item: { sender: 'shop/lead' } }, /names a sender/],
      [{ notice: { team: 'web' } }, /is of another team/],
    ] as const) {
      const forged = await flushed(entry);
      assert.equal(forged.attempts, 0, String(why));
      assert.match(forged.told.join(' '), why);
    }
    assert.equal((await flushed()).attempts, 1, 'the same entry with none of these goes');
  });

  it("is not sent when one message mixes the lead's notices and the alert jobs'", async () => {
    const { service, files, chat, clock, told } = world();
    const entry = (id: number, kind: NoticeKind) => ({ notice: { id, kind, team: 'shop', at: clock.now(), line: [{ text: 'x' }] }, connectors: ['phone'] });
    const mixed = { connector: 'phone', notices: [entry(1, 'decision'), entry(2, 'page')], at: clock.now(), tries: 0, notBefore: 0 };
    await files.write(`${DIR}/outbox.json`, JSON.stringify({ v: 1, nextId: 3, pending: [], deliveries: [mixed], made: [], lastDigest: {}, held: {} }));
    await service.flush();
    assert.equal(chat().attempts.length, 0);
    assert.match(told.join(' '), /did not take N1, N2 .*mixes the notices of two senders/);
  });

  it('is not sent when a link in it goes to a target the redaction would not have written', async () => {
    const link = (target?: string) => ({ line: [{ text: 'Outside failure: ' }, { text: 'see here', mark: { kind: 'link', ...(target === undefined ? {} : { target }) } }] });
    for (const target of ['http://github.com/a', ['https://me:pw', 'github.com/a'].join('@'), 'https://github.com/a?token=x', 'https://github.com/a#frag', 'javascript:alert(1)', undefined]) {
      const forged = await flushed(link(target));
      assert.equal(forged.attempts, 0, target);
      assert.match(forged.told.join(' '), /a link in it goes to an unsafe target/, target);
    }
    assert.equal((await flushed(link('https://github.com/a'))).attempts, 1);
  });
});

describe('the notice table (#2473)', () => {
  it('keeps one row per message a connector took, ids only, keyed by the session id', async () => {
    const { service, files } = world();
    await service.raise('lead', BLOCKER);
    const rows = await readNoticeRows(files, DIR);
    assert.deepEqual(rows, [{ at: '2026-11-30T22:05:00.000Z', session: 's-lead', team: 'shop', notice: 'N1', kind: 'blocker', task: 'T4', connector: 'phone', messages: ['1'] }]);
    assert.ok(!(await files.read(noticeTablePath(DIR)) ?? '').includes('CI red'), 'no text in the table');
  });

  it('drops rows past 30 days once the oldest is past its slack, and numbers on past the table when the outbox is lost', async () => {
    const { service, files, clock, told } = world();
    await service.raise('lead', BLOCKER);
    clock.advance((NOTICE_TABLE_KEEP_DAYS + 2) * 24 * 60 * MINUTE);
    await files.write(`${DIR}/outbox.json`, 'not json');
    await service.raise('lead', BLOCKER);
    const rows = await readNoticeRows(files, DIR);
    assert.deepEqual(rows.map((row) => row.notice), ['N2']);
    assert.equal(told.filter((line) => line.startsWith('chat outbox could not be read')).length, 1, 'the lead hears of the lost outbox once');
  });

  it('reads an outbox with one item that is no notice as lost, and keeps sending', async () => {
    const { service, chat, files, told } = world({ caps: { perSenderPerHour: 1, treePerHour: 1 } });
    await service.raise('lead', BLOCKER);
    await service.raise('lead', BLOCKER);
    const outbox = await outboxOf(files);
    const [held] = outbox.pending;
    assert.ok(held !== undefined, 'one notice is held');
    const bad = { ...outbox, pending: [{ ...held, notice: { ...held.notice, kind: 'gossip' } }] };
    await files.write(`${DIR}/outbox.json`, JSON.stringify(bad));
    await service.flush();
    await service.raise('lead', BLOCKER);
    assert.equal(told.filter((line) => line.startsWith('chat outbox could not be read')).length, 1);
    assert.ok(isOutboxState(JSON.parse((await files.read(`${DIR}/outbox.json`)) ?? '')), 'written back whole');
    assert.ok(chat().sent.length >= 1);
  });

  it('prunes the table again when its first line is torn', async () => {
    const { service, files, clock } = world();
    await service.raise('lead', BLOCKER);
    const table = (await files.read(noticeTablePath(DIR))) ?? '';
    await files.write(noticeTablePath(DIR), `{"at":"2026-11-30T2\n${table}`);
    clock.advance((NOTICE_TABLE_KEEP_DAYS + 2) * 24 * 60 * MINUTE);
    await service.raise('lead', BLOCKER);
    const rows = await readNoticeRows(files, DIR);
    assert.deepEqual(rows.map((row) => row.notice), ['N2']);
    assert.ok(!((await files.read(noticeTablePath(DIR))) ?? '').includes('2026-11-30T2\n'), 'the torn line is gone');
  });
});

describe('starting the chat connectors (#2473)', () => {
  it('waits on an app that cannot be reached, or a start that throws, and blames no credential', async () => {
    const throwing = new FakeChat();
    const chats = {
      down: new FakeChat().startsWith({ kind: 'unreachable', reason: 'no answer' }),
      broken: { start: () => Promise.reject(new Error('bug')), send: throwing.send, poll: throwing.poll },
    };
    const started = await startChats(chats);
    assert.deepEqual(started.ready, {});
    assert.deepEqual(started.outcomes, { down: 'waits', broken: 'waits' });
    assert.deepEqual(started.lines, [
      'chat connector down: its app could not be reached (no answer); it waits and tries again at the next start',
      'chat connector broken: its app could not be reached (bug); it waits and tries again at the next start',
    ]);
  });

  it("tells the three credential results apart: only a refused one ends the connector", async () => {
    const chats = {
      ready: new FakeChat(),
      missing: new FakeChat().startsWith({ kind: 'credential-missing', name: 'teamrig-chat-missing' }),
      locked: new FakeChat().startsWith({ kind: 'credential-locked', reason: 'keyring locked' }),
      refused: new FakeChat().startsWith({ kind: 'credential-refused', reason: '401' }),
      conflict: new FakeChat().startsWith({ kind: 'conflict', reason: '409' }),
    };
    const started = await startChats(chats);
    assert.deepEqual(Object.keys(started.ready), ['ready']);
    assert.deepEqual(started.outcomes, { ready: 'ready', missing: 'waits', locked: 'waits', refused: 'ended', conflict: 'waits' });
    assert.equal(started.lines.length, 4);
    assert.match(started.lines.find((line) => line.includes('refused:') || line.startsWith('chat connector refused')) ?? '', /until the owner replaces it/);
  });
});
