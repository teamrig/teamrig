import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ChatSource } from '../composition/chat-ports.ts';
import type { JsonRecord } from '../core/guards.ts';
import { TabNeedStore } from '../tabs/need.ts';
import { TEST_OWNER_CARD_FLAGS, TEST_CARD } from '../testing/card.ts';
import { APP, CliHarness, TEAM, TEAM_HOME, type RunOptions } from '../testing/cli-harness.ts';
import { chatCredentialDigest } from '../plugin-api/chat.ts';
import { FakeChat } from '../testing/fake-chat.ts';
import { FakeProcesses } from '../testing/fake-processes.ts';
import { flushChatOutbox, raiseChatNotice, raiseChatPage, type ChatTeam } from './chat-raise.ts';
import { openKit, rosterOf } from './kit.ts';
import { EXIT, type CliRuntime } from './runtime.ts';

/** #2806 deliverable 8: each outbound event sends one notice of its kind to each connector its kind names, and to no other. */
const ALPHA_TAB = '0123abcd-0000-4000-8000-0000000000a1';
const LEAD_TAB = '0123abcd-0000-4000-8000-0000000000b2';
/** The environment of a run in the lead's own tab, once {@link bindLead} bound it. */
const LEAD_ENV = { CLAUDE_CODE_SESSION_ID: LEAD_TAB };
/** What the lead is told of a lead's kind raised from a tab that is not its own. */
const NOT_THE_LEAD = /chat notice not sent: a blocker notice goes only from a tab bound to the team's lead/;
const LEAD_INBOX = join(TEAM_HOME, 'state', 'inbox', 'lead.md');

/** A source over `fakes`: each configured id with a fake is a chat connector, every other section is not. */
function chatsOf(fakes: Readonly<Record<string, FakeChat>>): ChatSource {
  const ids = (config: { readonly connectors: Readonly<Record<string, unknown>> }): Promise<readonly string[]> => Promise.resolve(Object.keys(config.connectors).filter((id) => Object.hasOwn(fakes, id)));
  return {
    ids,
    ports: async (config) => {
      const named = await ids(config);
      return { ports: Object.fromEntries(Object.entries(fakes).filter(([id]) => named.includes(id))), problems: [] };
    },
  };
}

/** A team with chat connectors `a` and `b` (and a code host that is none), blockers mapped to a and decisions to b. */
function teamWith(chat: JsonRecord = { notices: { ask: ['b'], blocker: ['a'], decision: ['b'], meeting: ['b'], page: ['a'] } }): CliHarness {
  return new CliHarness({ ...TEAM, connectors: { a: {}, b: {}, jira: {} }, chat });
}

/** Binds {@link LEAD_TAB} to the lead, as the lead's first inbox read in its tab does. */
async function bindLead(kit: CliHarness): Promise<void> {
  const read = await kit.run(['inbox', 'read', '--session', 'lead'], { env: LEAD_ENV });
  assert.equal(read.code, EXIT.ok, read.stderr.join('\n'));
}

describe('chat notices beside the local ones (#2806)', () => {
  it('sends a blocker the lead sets to the connector its kind names, its first line led by team, lead and task', async () => {
    const kit = teamWith();
    const a = new FakeChat();
    const b = new FakeChat();
    const options: RunOptions = { chats: chatsOf({ a, b }), env: LEAD_ENV };
    await bindLead(kit);
    const added = await kit.run(['add', '--title', 'Restore the queue', '--description', 'every merge waits on it', '--priority', 'blocker', '--owner', 'bravo', '--session', 'lead'], options);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    assert.equal(a.sent.length, 1);
    assert.deepEqual(b.sent, []);
    const [first, second] = (a.texts()[0] ?? '').split('\n');
    assert.match(first ?? '', /^app · app-lead · T1 · \d\d:\d\d \S+ · N1$/);
    assert.equal(second, 'Blocker: Restore the queue · status open');
  });

  it("sends nothing for a worker's blocker: it reaches the user through its lead (D1)", async () => {
    const kit = teamWith();
    const a = new FakeChat();
    const added = await kit.run(['add', '--title', 'Restore the queue', '--description', 'why', '--priority', 'blocker', '--owner', 'bravo', '--session', 'alpha'], { chats: chatsOf({ a }) });
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    assert.deepEqual(a.sent, []);
  });

  it('keeps a blocker set with --session lead off the chat when no tab bound to the lead runs it, and tells the lead', async () => {
    const runs: readonly (readonly [string, NonNullable<RunOptions['env']>])[] = [
      ['an unbound tab', { CLAUDE_CODE_SESSION_ID: LEAD_TAB }],
      ['a run no session started', {}],
    ];
    for (const [name, env] of runs) {
      const kit = teamWith();
      const a = new FakeChat();
      const added = await kit.run(['add', '--title', 'Restore the queue', '--description', 'why', '--priority', 'blocker', '--owner', 'bravo', '--session', 'lead'], { chats: chatsOf({ a }), env });
      assert.equal(added.code, EXIT.ok, `${name}: ${added.stderr.join('\n')}`);
      assert.deepEqual(a.sent, [], name);
      assert.match((await kit.files.read(LEAD_INBOX)) ?? '', NOT_THE_LEAD, name);
    }
  });

  it("sends each card of the batch the lead asks as a decision, with the card's question", async () => {
    const kit = teamWith();
    const b = new FakeChat();
    const options: RunOptions = { chats: chatsOf({ b }), env: LEAD_ENV };
    await bindLead(kit);
    await kit.run(['add', '--title', 'Pick the tier', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    const set = await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'two options', ...TEST_OWNER_CARD_FLAGS, '--session', 'alpha']);
    assert.equal(set.code, EXIT.ok, set.stderr.join('\n'));
    const asked = await kit.run(['decisions', 'asked', '--session', 'lead'], options);
    assert.equal(asked.code, EXIT.ok, asked.stderr.join('\n'));
    assert.equal(b.sent.length, 1);
    assert.ok((b.texts()[0] ?? '').includes(`Decision needed: ${TEST_CARD.question}`), b.texts()[0]);
  });

  it("tells of a tab's ask from the host's alert job, naming the tab and the kind, never the ask's own words", async () => {
    const kit = teamWith();
    const b = new FakeChat();
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB } });
    kit.sessionProcesses.add({ pid: 7100, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });
    await new TabNeedStore(kit.files, { tabs: join(TEAM_HOME, 'state', 'tabs'), tabAsks: join(TEAM_HOME, 'state', 'tab-asks.stamp') }).record({ session: 'bravo', state: 'waiting', kind: 'permission', text: 'Bash: cat secret-notes', task: 'T1', pid: 7100, since: '2030-01-08T09:58:00.000Z' });
    const look = { stdin: JSON.stringify({ session_id: ALPHA_TAB, cwd: APP }), processes: new FakeProcesses(), platform: 'win32' as const, chats: chatsOf({ b }) };
    assert.equal((await kit.run(['hook', 'needs-you'], look)).code, EXIT.ok);
    assert.equal(b.sent.length, 1);
    const text = b.texts()[0] ?? '';
    assert.match(text.split('\n')[0] ?? '', /^app · alerts · T1 · /);
    assert.equal(text.split('\n')[1], 'Needs you: app-bravo · for permission');
    assert.ok(!text.includes('secret-notes'), text);
    // The ask is told once: the next look sends nothing new.
    assert.equal((await kit.run(['hook', 'needs-you'], look)).code, EXIT.ok);
    assert.equal(b.sent.length, 1);
  });

  it("sends a meeting's notice from the alert job: its stage, slot and cards, never its about line", async () => {
    const kit = teamWith();
    const b = new FakeChat();
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB } });
    const booked = await kit.run(['meeting', 'schedule', '--meets', 'alpha', '--at', '2030-01-08 14:00', '--about', 'the release plan', '--session', 'lead']);
    assert.equal(booked.code, EXIT.ok, booked.stdout.join('\n'));
    kit.clock.advance(4 * 3_600_000);
    const due = await kit.run(['hook', 'meeting-due'], { stdin: JSON.stringify({ session_id: ALPHA_TAB, cwd: APP }), processes: new FakeProcesses(), platform: 'win32', chats: chatsOf({ b }) });
    assert.equal(due.code, EXIT.ok, due.stderr.join('\n'));
    assert.equal(b.sent.length, 1);
    const text = b.texts()[0] ?? '';
    assert.equal(text.split('\n')[1], 'Meeting: start · at 14:00 · cards 0');
    assert.ok(!text.includes('release plan'), text);
  });

  it('goes to the one chat connector for every kind while the map is empty, and nowhere for a team with none', async () => {
    const one = new CliHarness({ ...TEAM, connectors: { a: {}, jira: {} } });
    const a = new FakeChat();
    await bindLead(one);
    await one.run(['add', '--title', 'Restore the queue', '--description', 'why', '--priority', 'blocker', '--owner', 'bravo', '--session', 'lead'], { chats: chatsOf({ a }), env: LEAD_ENV });
    assert.equal(a.sent.length, 1);
    const none = new CliHarness({ ...TEAM, connectors: { jira: {} } });
    await bindLead(none);
    const added = await none.run(['add', '--title', 'Restore the queue', '--description', 'why', '--priority', 'blocker', '--owner', 'bravo', '--session', 'lead'], { chats: chatsOf({ a }), env: LEAD_ENV });
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    assert.equal(a.sent.length, 1);
  });

  it("tells the lead once when a connector refuses a notice, and the local notice is untouched", async () => {
    const kit = teamWith();
    const a = new FakeChat().answersNext({ kind: 'refused', reason: 'chat not found', marks: false });
    await bindLead(kit);
    const added = await kit.run(['add', '--title', 'Restore the queue', '--description', 'why', '--priority', 'blocker', '--owner', 'bravo', '--session', 'lead'], { chats: chatsOf({ a }), env: LEAD_ENV });
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    assert.deepEqual(a.sent, []);
    const inbox = (await kit.files.read(LEAD_INBOX)) ?? '';
    assert.match(inbox, /chat connector a did not take N1 \(refused: chat not found\); it is not sent again/);
    assert.ok((await kit.files.read(join(TEAM_HOME, 'state', 'inbox', 'bravo.md')))?.includes('T1'), 'the owner still has its line');
  });
});

/** The team as a command opens it. */
async function opened(runtime: CliRuntime): Promise<ChatTeam> {
  const kit = await openKit(runtime, 'app');
  const config = kit.load.status === 'loaded' ? kit.load.config : assert.fail('the config did not load');
  return { paths: kit.paths, config, roster: await rosterOf(runtime, kit, config) };
}

describe('raiseChatNotice and the outbox flush (#2806)', () => {
  it('pages through the connector the page kind names, and is off for a team with no connector', async () => {
    const kit = teamWith();
    const a = new FakeChat();
    const result = await raiseChatPage(kit.runtime({ chats: chatsOf({ a }) }), 'app', { source: 'claude', failure: 'login-expired' });
    assert.equal(result.kind, 'queued');
    assert.equal((a.texts()[0] ?? '').split('\n')[1], 'Outside failure: claude · failing login-expired');
    const bare = new CliHarness(TEAM);
    assert.deepEqual(await raiseChatPage(bare.runtime({ chats: chatsOf({ a }) }), 'app', { source: 'claude', failure: 'x' }), { kind: 'off' });
  });

  it("refuses a lead's kind raised in another session's tab, whatever session its environment names, and queues nothing", async () => {
    const kit = teamWith();
    const a = new FakeChat();
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB } });
    const runtime = kit.runtime({ chats: chatsOf({ a }), env: { CLAUDE_CODE_SESSION_ID: ALPHA_TAB, TEAMRIG_SESSION: 'lead' } });
    const result = await raiseChatNotice(runtime, await opened(runtime), { kind: 'blocker', task: 'T1', fields: { title: 'CI red' } });
    assert.equal(result.kind, 'refused');
    assert.deepEqual(a.sent, []);
    assert.equal(await kit.files.read(join(TEAM_HOME, 'state', 'chat', 'outbox.json')), undefined);
    assert.match((await kit.files.read(LEAD_INBOX)) ?? '', NOT_THE_LEAD);
  });

  it('sends one test notice before the first notice of a new credential, and none at the next', async () => {
    const kit = teamWith();
    const a = new FakeChat().startsWith({ kind: 'ready', credential: chatCredentialDigest('first') });
    const runtime = kit.runtime({ chats: chatsOf({ a }) });
    const team = await opened(runtime);
    const page = { kind: 'page' as const, fields: { source: 'ci', failure: 'red' } };
    await raiseChatNotice(runtime, team, page);
    await raiseChatNotice(runtime, team, page);
    assert.deepEqual(a.texts().map((text) => text.split('\n')[1]), ["Test: this chat now gets the team's notices", 'Outside failure: ci · failing red', 'Outside failure: ci · failing red']);
  });

  it('tells the lead why a connector did not start, only when a notice could not go', async () => {
    const kit = teamWith({});
    const a = new FakeChat().startsWith({ kind: 'credential-missing', name: 'teamrig-chat-a-token' });
    const chats: ChatSource = { ids: async () => ['a', 'b'], ports: async () => ({ ports: { a }, problems: ['chat connector b not started: its adapter builds no chat port'] }) };
    const runtime = kit.runtime({ chats });
    const result = await raiseChatNotice(runtime, await opened(runtime), { kind: 'page', fields: { source: 'ci', failure: 'red' } });
    assert.deepEqual(result, { kind: 'unrouted' });
    const inbox = (await kit.files.read(LEAD_INBOX)) ?? '';
    assert.ok(inbox.includes('its credential teamrig-chat-a-token is not saved yet'), inbox);
    assert.ok(inbox.includes('its adapter builds no chat port'), inbox);
  });

  it('returns an error and tells the lead when the connectors cannot be built, never throwing', async () => {
    const kit = teamWith();
    const chats: ChatSource = { ids: async () => ['a'], ports: () => Promise.reject(new Error('the adapter table is broken')) };
    const runtime = kit.runtime({ chats });
    const team = await opened(runtime);
    assert.deepEqual(await raiseChatNotice(runtime, team, { kind: 'page', fields: { source: 'x', failure: 'y' } }), { kind: 'error', reason: 'the adapter table is broken' });
    assert.ok(((await kit.files.read(LEAD_INBOX)) ?? '').includes('chat notice not sent: the adapter table is broken'));
    assert.equal(await flushChatOutbox(runtime, team), 0);
  });

  it('sends a digest held past its window at the next flush, and flushes nothing while the outbox is empty', async () => {
    const kit = teamWith();
    const b = new FakeChat();
    await bindLead(kit);
    const runtime = kit.runtime({ chats: chatsOf({ b }), env: LEAD_ENV });
    const team = await opened(runtime);
    assert.equal(await flushChatOutbox(runtime, team), 0);
    await raiseChatNotice(runtime, team, { kind: 'decision', fields: { question: 'Ship it?' } });
    await raiseChatNotice(runtime, team, { kind: 'decision', fields: { question: 'Ship the other?' } });
    assert.equal(b.sent.length, 1);
    kit.clock.advance(team.config.chat.caps.digestMinutes * 60_000);
    assert.equal(await flushChatOutbox(runtime, team), 1);
    assert.ok((b.texts()[1] ?? '').includes('Ship the other?'));
    await kit.files.write(join(TEAM_HOME, 'state', 'chat', 'outbox.json'), 'not json');
    assert.equal(await flushChatOutbox(runtime, team), 0);
    const none = kit.runtime({ chats: chatsOf({}) });
    await raiseChatNotice(runtime, team, { kind: 'decision', fields: { question: 'One more?' } });
    assert.equal(await flushChatOutbox(none, team), 0);
    const bare = new CliHarness(TEAM).runtime();
    assert.equal(await flushChatOutbox(bare, await opened(bare)), 0);
  });
});
