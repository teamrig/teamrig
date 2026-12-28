import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chatDeps, connectorDeps } from '../testing/adapter-deps.ts';
import { FakeChat } from '../testing/fake-chat.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { recordingRunner } from '../testing/waking-host.ts';
import { chatDeclarationData, connectorDeclarationData } from '../testing/manifests.ts';
import { assertSameHeld } from '../testing/held-texts.ts';
import { outsideText } from '../outside-text/outside-text.ts';
import { chatCredentialDigest, chatCredentialPrefix, isChatCredentialDigest, isChatCredentialName } from './chat.ts';
import type { JsonRecord } from '../core/guards.ts';
import { CHAT_SENDERS_KEY, connectorDeclarationProblems, defineChatConnector, defineConnector, isConnectorDeclaration, type ConnectorDeclaration } from './connector.ts';
import type { ChatDeps } from './chat.ts';
import { isRecord } from '../core/guards.ts';

/** The chat declaration data, checked as the loader checks it. */
function chatDeclaration(): ConnectorDeclaration {
  const data = chatDeclarationData();
  assert.ok(isConnectorDeclaration(data), connectorDeclarationProblems(data).join('; '));
  return data;
}

/** #2473 slice 1: the chat kind, its port and the narrower deps a chat connector gets (review C2). */
const DECLARATION = chatDeclaration();

describe('a chat connector declaration (#2473)', () => {
  it('is of the chat kind alone and names the hosts its app is reached at', () => {
    assert.deepEqual(connectorDeclarationProblems(chatDeclarationData()), []);
    assert.deepEqual(connectorDeclarationProblems(chatDeclarationData({ chatHosts: ['api.telegram.org', 'core.example'] })), []);
  });

  it('refuses a chat connector of another kind too, one with no hosts, and hosts on another kind', () => {
    assert.deepEqual(connectorDeclarationProblems(chatDeclarationData({ kinds: ['chat', 'tracker'] })).filter((each) => !each.includes('is not unsupported')), ['a chat connector is of the chat kind alone']);
    for (const chatHosts of [undefined, [], ['API.example.org'], ['https://api.example.org'], ['localhost'], [7]]) {
      assert.deepEqual(connectorDeclarationProblems(chatDeclarationData({ chatHosts })), ['its chatHosts must name each host its app is reached at, in lower case'], JSON.stringify(chatHosts));
    }
    assert.deepEqual(connectorDeclarationProblems(connectorDeclarationData({ chatHosts: ['api.example.org'] })), ['its chatHosts are only for a chat connector']);
  });

  it('claims no chat feature on a tracker or code host', () => {
    const manifest = connectorDeclarationData()['manifest'];
    assert.ok(isRecord(manifest));
    const claims = connectorDeclarationData({ manifest: { ...manifest, 'chat.send': { kind: 'supported', proofs: [] } } });
    assert.deepEqual(connectorDeclarationProblems(claims), ['chat.send is not unsupported, but its kinds do not list chat']);
  });
});

describe('defineChatConnector (#2473 review C2)', () => {
  function built(over: Parameters<typeof connectorDeps>[0] = {}): ChatDeps {
    let got: ChatDeps | undefined;
    const adapter = defineChatConnector({
      declaration: DECLARATION,
      parseConfig: () => ({}),
      create: (deps) => {
        got = deps;
        return new FakeChat();
      },
    });
    const ports = adapter.configure({}, () => assert.fail('no config problem'))(connectorDeps(over));
    assert.ok(ports.chat instanceof FakeChat);
    assert.ok(got !== undefined);
    return got;
  }

  it('hands its create no program runner and only the http, credentials, scanner and environment', () => {
    const deps = built({ run: recordingRunner([]) });
    assert.deepEqual(Object.keys(deps).sort(), ['credentials', 'env', 'http', 'scanner']);
  });

  it("fails a request to a host outside the declaration's chatHosts unsent, and sends one to its own", async () => {
    const http = new FakeHttp();
    const deps = built({ http });
    for (const url of ['https://evil.example/x', 'https://api.chat.example.evil.example/x', 'not a url']) {
      const result = await deps.http.send({ method: 'GET', url });
      assert.equal(result.kind, 'failed', url);
    }
    assert.equal(http.requests.length, 0, 'nothing reached the client');
    await deps.http.send({ method: 'POST', url: 'https://API.chat.example/send', body: '{}' });
    assert.equal(http.requests.length, 1);
  });

  it('reads only its own keys from the credential store, never another connector\'s', async () => {
    const store = new FakeCredentials().saves('teamrig-chat-some-chat', 'own').saves('teamrig-gh-acme', 'other').saves('teamrig-chat-some-chat.2', 'own2').saves('teamrig-chat-some-chat-2', 'theirs');
    const deps = built({ credentials: store });
    assert.deepEqual(await deps.credentials.read('teamrig-chat-some-chat'), { kind: 'found', secret: 'own' });
    assert.deepEqual(await deps.credentials.read('teamrig-chat-some-chat.2'), { kind: 'found', secret: 'own2' });
    for (const name of ['teamrig-gh-acme', 'teamrig-chat-some-chatx', 'teamrig-chat-other', 'teamrig-chat-some-chat-2']) {
      assert.equal((await deps.credentials.read(name)).kind, 'failed', name);
    }
    assert.deepEqual(store.reads, ['teamrig-chat-some-chat', 'teamrig-chat-some-chat.2'], 'a refused name is never looked up');
    assert.equal(deps.credentials.prefix, chatCredentialPrefix('some-chat'));
  });

  it('is the only way to make a chat connector: defineConnector refuses the chat kind', () => {
    assert.throws(() => defineConnector({ declaration: DECLARATION, parseConfig: () => ({}), create: () => ({}) }), /made by defineChatConnector/);
  });

  it("keeps the senders of its section from it: they are core's key, never a stray one or the connector's to read (#2473)", () => {
    let seen: JsonRecord | undefined;
    const adapter = defineChatConnector({
      declaration: { ...DECLARATION, configKeys: { token: 'the token' } },
      parseConfig: (section) => {
        seen = section;
        return {};
      },
      create: () => new FakeChat(),
    });
    const problems: string[] = [];
    adapter.configure({ token: 'x', senders: [{ id: '42', role: 'owner' }], extra: 1 }, (key) => problems.push(key));
    assert.deepEqual(seen, { token: 'x', extra: 1 });
    assert.deepEqual(problems, ['extra']);
    assert.equal(CHAT_SENDERS_KEY, 'senders');
  });

  it('names its own keys by prefix, or the prefix, a dot and more, which no connector id can hold', () => {
    assert.equal(isChatCredentialName('tg', 'teamrig-chat-tg'), true);
    assert.equal(isChatCredentialName('tg', 'teamrig-chat-tg.webhook'), true);
    assert.equal(isChatCredentialName('tg', 'teamrig-chat-tgx'), false);
    assert.equal(isChatCredentialName('tg', 'teamrig-chat'), false);
    assert.equal(isChatCredentialName('tg', 'teamrig-chat-tg.'), false);
    // Ids hold dashes, so the names of connector tg and connector tg-bot are kept apart.
    assert.equal(isChatCredentialName('tg', 'teamrig-chat-tg-bot'), false);
    assert.equal(isChatCredentialName('tg', 'teamrig-chat-tg-bot-token'), false);
    assert.equal(isChatCredentialName('tg', 'teamrig-chat-tg-bot.token'), false);
  });
});

describe("a chat credential's digest (#2473 slice 2)", () => {
  it('is marked sha256, the same for the same credential and another for another, and never the credential', () => {
    const digest = chatCredentialDigest('a-credential');
    assert.match(digest, /^sha256:[0-9a-f]{64}$/);
    assert.ok(isChatCredentialDigest(digest));
    assert.equal(chatCredentialDigest('a-credential'), digest);
    assert.notEqual(chatCredentialDigest('another'), digest);
    for (const raw of ['', 'a-credential', 'a1'.repeat(32), digest.toUpperCase(), `${digest}0`, `${digest}\n`]) {
      assert.equal(isChatCredentialDigest(raw), false, JSON.stringify(raw));
    }
  });
});

describe('the fake chat connector', () => {
  it('records each body, answers as set, and hands queued replies once', async () => {
    const chat = new FakeChat().answersNext({ kind: 'retry-after', seconds: 3 });
    assert.deepEqual(await chat.send({ text: 'a', marks: [] }), { kind: 'retry-after', seconds: 3 });
    assert.deepEqual(await chat.send({ text: 'b', marks: [{ kind: 'bold', start: 0, end: 1 }] }), { kind: 'sent', messageIds: ['1'] });
    assert.deepEqual(chat.texts(), ['b']);
    chat.receives({ chat: 'c', sender: 's', message: 'm1', sentAt: 1, text: outsideText('hi'), edit: false, forwarded: false, kind: 'text' });
    const page = await chat.poll(undefined);
    assertSameHeld(page.replies.map((each) => each.text), [outsideText('hi')]);
    assert.deepEqual((await chat.poll(page.cursor)).replies, []);
    assert.deepEqual(await chat.startsWith({ kind: 'conflict', reason: '409' }).start(), { kind: 'conflict', reason: '409' });
  });

  it('answers an unknown send and a refused one with marks as set, and counts every attempt', async () => {
    const chat = new FakeChat().answersNext({ kind: 'unknown', reason: 'timed out after the request left' }, { kind: 'refused', reason: 'bad entities', marks: true });
    assert.deepEqual(await chat.send({ text: 'a', marks: [] }), { kind: 'unknown', reason: 'timed out after the request left' });
    assert.deepEqual(await chat.send({ text: 'b', marks: [{ kind: 'bold', start: 0, end: 1 }] }), { kind: 'refused', reason: 'bad entities', marks: true });
    assert.deepEqual(chat.attempts.map((body) => body.text), ['a', 'b']);
    assert.deepEqual(chat.texts(), [], 'neither is known to have arrived');
  });

  it('builds through chatDeps as the loader would hand them', () => {
    assert.deepEqual(Object.keys(chatDeps(DECLARATION)).sort(), ['credentials', 'env', 'http', 'scanner']);
  });
});
