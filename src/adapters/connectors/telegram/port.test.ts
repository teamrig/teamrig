import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chatCredentialDigest, type ChatBody } from '../../../plugin-api/index.ts';
import { chatDeps } from '../../../testing/adapter-deps.ts';
import { FakeCredentials } from '../../../testing/fake-credentials.ts';
import { FakeHttp } from '../../../testing/fake-http.ts';
import type { TelegramConfig } from './config.ts';
import { declaration } from './declaration.ts';
import { TelegramChat } from './port.ts';

/** The name the bot's token is saved under. */
const NAME = 'teamrig-chat-telegram';
/** A made-up bot's token: its id, then its secret half. */
const BOT = ['123', 'the-token'].join(':');
const GET_ME = `https://api.telegram.org/bot${BOT}/getMe`;
const SEND = `https://api.telegram.org/bot${BOT}/sendMessage`;
const CHAT = 42;
const NO_PREVIEW = { link_preview_options: { is_disabled: true } };
const BAD_ENTITIES = "Bad Request: can't parse entities";

interface Kit {
  readonly chat: TelegramChat;
  readonly http: FakeHttp;
  readonly credentials: FakeCredentials;
}

/** The port over a fake Bot API, its token saved and its chat configured unless the arguments say otherwise. */
function kit(credentials: FakeCredentials = new FakeCredentials().saves(NAME, BOT), config: TelegramConfig = { chat: CHAT }): Kit {
  const http = new FakeHttp();
  return { chat: new TelegramChat(chatDeps(declaration, { http, credentials }), config), http, credentials };
}

function arrives(http: FakeHttp, id: number): FakeHttp {
  return http.answers('POST', SEND, 200, JSON.stringify({ ok: true, result: { message_id: id } }));
}

function refuses(http: FakeHttp, status: number, description: string): FakeHttp {
  return http.answers('POST', SEND, status, JSON.stringify({ ok: false, error_code: status, description }));
}

/** The payloads sent to the app, in order. */
function sent(http: FakeHttp): readonly unknown[] {
  return http.requests.map((request) => {
    assert.ok('body' in request && request.body !== undefined);
    const value: unknown = JSON.parse(request.body);
    return value;
  });
}

const PLAIN: ChatBody = { text: 'Three tasks wait.', marks: [] };
const BOLD: ChatBody = { text: 'Three tasks wait.', marks: [{ kind: 'bold', start: 0, end: 5 }] };
const BOLD_ENTITY = { type: 'bold', offset: 0, length: 5 };

/** Three parts, cut at the blank lines: `a`s, then `b`s whose first 5 are bold, then `c`s. */
const A = `${'a'.repeat(3000)}\n\n`;
const B = `${'b'.repeat(3000)}\n\n`;
const C = 'c'.repeat(3000);
const LONG: ChatBody = { text: `${A}${B}${C}`, marks: [{ kind: 'bold', start: A.length, end: A.length + 5 }] };

describe('the Telegram start (T5809)', () => {
  it("asks the app who the bot is, and is ready with its token's digest, never the token", async () => {
    const { chat, http, credentials } = kit();
    http.answers('POST', GET_ME, 200, '{"ok":true,"result":{"id":123}}');
    assert.deepEqual(await chat.start(), { kind: 'ready', credential: chatCredentialDigest(BOT) });
    assert.deepEqual(credentials.reads, [NAME]);
    assert.deepEqual(http.requests.map((request) => request.url), [GET_ME]);
  });

  it('waits on a token that is not saved or cannot be read, and asks the app nothing', async () => {
    const missing = kit(new FakeCredentials());
    assert.deepEqual(await missing.chat.start(), { kind: 'credential-missing', name: NAME });
    const locked = kit(new FakeCredentials().failsOn(NAME, 'the keyring is locked'));
    assert.deepEqual(await locked.chat.start(), { kind: 'credential-locked', reason: 'the keyring is locked' });
    assert.deepEqual([...missing.http.requests, ...locked.http.requests], []);
  });

  it('refuses a saved value that is no token, without sending it or quoting it', async () => {
    const { chat, http } = kit(new FakeCredentials().saves(NAME, '../oops?x'));
    assert.deepEqual(await chat.start(), { kind: 'credential-refused', reason: `what is saved as ${NAME} is not shaped as a bot's token, so it was not sent` });
    assert.deepEqual(http.requests, []);
  });

  it("refuses another service's key saved under the bot's name, with no request made", async () => {
    for (const saved of ['no-colon-here', '123:one:two', 'key9:the-rest']) {
      const { chat, http } = kit(new FakeCredentials().saves(NAME, saved));
      assert.equal((await chat.start()).kind, 'credential-refused', saved);
      assert.deepEqual(http.requests, [], saved);
    }
  });

  it('reads 401 and 404 as a refused token, and any other failure as an app out of reach', async () => {
    for (const [status, kind] of [[401, 'credential-refused'], [404, 'credential-refused'], [400, 'unreachable'], [403, 'unreachable'], [429, 'unreachable']] as const) {
      const { chat, http } = kit();
      http.answers('POST', GET_ME, status);
      assert.deepEqual(await chat.start(), { kind, reason: `it answered ${status}` });
    }
    const down = kit();
    down.http.answers('POST', GET_ME, 502);
    assert.equal((await down.chat.start()).kind, 'unreachable');
    const offline = kit();
    offline.http.failsOn('POST', GET_ME, 'no network');
    assert.deepEqual(await offline.chat.start(), { kind: 'unreachable', reason: 'no network' });
  });

  it('reads the token again at each start, so a new one is taken', async () => {
    const { chat, http, credentials } = kit();
    http.answers('POST', GET_ME, 401);
    assert.equal((await chat.start()).kind, 'credential-refused');
    const next = ['456', 'another'].join(':');
    credentials.saves(NAME, next);
    http.answers('POST', `https://api.telegram.org/bot${next}/getMe`, 200, '{"ok":true,"result":{}}');
    assert.deepEqual(await chat.start(), { kind: 'ready', credential: chatCredentialDigest(next) });
  });
});

describe('the Telegram send (T5809)', () => {
  it('sends the words to the one private chat, with no parse mode and no link preview', async () => {
    const { chat, http } = kit();
    arrives(http, 7);
    assert.deepEqual(await chat.send(PLAIN), { kind: 'sent', messageIds: ['7'] });
    assert.deepEqual(sent(http), [{ chat_id: CHAT, text: PLAIN.text, ...NO_PREVIEW }]);
  });

  it('sends the marks as entities', async () => {
    const { chat, http } = kit();
    arrives(http, 7);
    assert.deepEqual(await chat.send(BOLD), { kind: 'sent', messageIds: ['7'] });
    assert.deepEqual(sent(http), [{ chat_id: CHAT, text: BOLD.text, entities: [BOLD_ENTITY], ...NO_PREVIEW }]);
  });

  it('reads the token once for a start and the sends after it', async () => {
    const { chat, http, credentials } = kit();
    http.answers('POST', GET_ME, 200, '{"ok":true,"result":{}}');
    arrives(http, 7);
    await chat.start();
    await chat.send(PLAIN);
    await chat.send(PLAIN);
    assert.deepEqual(credentials.reads, [NAME]);
  });

  it('fails with nothing sent when there is no chat, no token, none that reads or fits, or no text', async () => {
    const cases: readonly (readonly [Kit, ChatBody, string])[] = [
      [kit(undefined, { chat: undefined }), PLAIN, 'no private chat is configured'],
      [kit(new FakeCredentials()), PLAIN, `the credential ${NAME} is not saved`],
      [kit(new FakeCredentials().failsOn(NAME, 'the keyring is locked')), PLAIN, 'the keyring is locked'],
      [kit(new FakeCredentials().saves(NAME, 'a b')), PLAIN, `what is saved as ${NAME} is not shaped as a bot's token, so it was not sent`],
      [kit(), { text: ' \n ', marks: [] }, 'the message holds no text'],
    ];
    for (const [{ chat, http }, body, reason] of cases) {
      assert.deepEqual(await chat.send(body), { kind: 'failed', reason });
      assert.deepEqual(http.requests, []);
    }
  });

  it('passes on the wait the app names, and a short one of its own when it names none', async () => {
    const named = kit();
    named.http.answers('POST', SEND, 429, '{"ok":false,"parameters":{"retry_after":30}}');
    assert.deepEqual(await named.chat.send(PLAIN), { kind: 'retry-after', seconds: 30 });
    const bare = kit();
    bare.http.answers('POST', SEND, 429);
    assert.deepEqual(await bare.chat.send(PLAIN), { kind: 'retry-after', seconds: 5 });
  });

  it('blames the marks only for a 400 that speaks of entities on a body that had some, and leaves the resend to core', async () => {
    const cases: readonly (readonly [ChatBody, number, string, boolean])[] = [
      [BOLD, 400, BAD_ENTITIES, true],
      [BOLD, 400, 'Bad Request: chat not found', false],
      [PLAIN, 400, BAD_ENTITIES, false],
      [BOLD, 403, BAD_ENTITIES, false],
    ];
    for (const [body, status, description, marks] of cases) {
      const { chat, http } = kit();
      refuses(http, status, description);
      assert.deepEqual(await chat.send(body), { kind: 'refused', reason: `it answered ${status}: ${description}`, marks });
      assert.equal(http.requests.length, 1);
    }
  });

  it('calls a send with no answer unknown, never failed: it may have arrived', async () => {
    const cut = kit();
    cut.http.failsOn('POST', SEND, 'timed out');
    assert.deepEqual(await cut.chat.send(PLAIN), { kind: 'unknown', reason: 'timed out' });
    const down = kit();
    down.http.answers('POST', SEND, 500);
    assert.equal((await down.chat.send(PLAIN)).kind, 'unknown');
  });

  it('calls a send the app took sent, even when its answer names no message', async () => {
    const { chat, http } = kit();
    http.answers('POST', SEND, 200, '{"ok":true,"result":true}');
    assert.deepEqual(await chat.send(PLAIN), { kind: 'sent', messageIds: [] });
  });
});

describe('a Telegram send in parts (T5809)', () => {
  const partA = { chat_id: CHAT, text: A, ...NO_PREVIEW };
  const partB = { chat_id: CHAT, text: B, entities: [BOLD_ENTITY], ...NO_PREVIEW };
  const plainB = { chat_id: CHAT, text: B, ...NO_PREVIEW };
  const partC = { chat_id: CHAT, text: C, ...NO_PREVIEW };

  it('sends each part in turn and names every message', async () => {
    const { chat, http } = kit();
    arrives(arrives(arrives(http, 1), 2), 3);
    assert.deepEqual(await chat.send(LONG), { kind: 'sent', messageIds: ['1', '2', '3'] });
    assert.deepEqual(sent(http), [partA, partB, partC]);
  });

  it('answers as for one message while no part has arrived', async () => {
    const { chat, http } = kit();
    http.answers('POST', SEND, 429, '{"ok":false,"parameters":{"retry_after":9}}');
    assert.deepEqual(await chat.send(LONG), { kind: 'retry-after', seconds: 9 });
    assert.equal(http.requests.length, 1);
  });

  it('sends a later part refused with its formatting once more without it, whatever the words, then the rest', async () => {
    for (const description of [BAD_ENTITIES, 'Bad Request: some new wording']) {
      const { chat, http } = kit();
      arrives(arrives(refuses(arrives(http, 1), 400, description), 2), 3);
      assert.deepEqual(await chat.send(LONG), { kind: 'sent', messageIds: ['1', '2', '3'], unformatted: true });
      assert.deepEqual(sent(http), [partA, partB, plainB, partC]);
    }
  });

  it('ends unknown, counting what arrived, when a later part fails for any cause, and sends no more', async () => {
    const cases: readonly (readonly [(http: FakeHttp) => FakeHttp, string, number])[] = [
      [(http) => refuses(http, 403, 'Forbidden: bot was blocked by the user'), 'it answered 403: Forbidden: bot was blocked by the user', 2],
      [(http) => refuses(http, 429, 'Too Many Requests'), 'it answered 429: Too Many Requests', 2],
      [(http) => http.failsOn('POST', SEND, 'timed out'), 'timed out', 2],
      [(http) => refuses(refuses(http, 400, BAD_ENTITIES), 400, 'Bad Request: message is too long'), 'it answered 400: Bad Request: message is too long', 3],
    ];
    for (const [fail, why, requests] of cases) {
      const { chat, http } = kit();
      fail(arrives(http, 1));
      assert.deepEqual(await chat.send(LONG), { kind: 'unknown', reason: `1 of 3 parts arrived; for the next, ${why}` });
      assert.equal(http.requests.length, requests, why);
    }
  });

  it('does not send a later part again when it had no formatting to drop', async () => {
    const { chat, http } = kit();
    refuses(arrives(arrives(http, 1), 2), 400, 'Bad Request: chat not found');
    assert.deepEqual(await chat.send(LONG), { kind: 'unknown', reason: '2 of 3 parts arrived; for the next, it answered 400: Bad Request: chat not found' });
    assert.equal(http.requests.length, 3);
  });
});

describe('the Telegram poll (T5809)', () => {
  it('reads no replies yet, keeps the cursor and asks the app nothing', async () => {
    const { chat, http } = kit();
    assert.deepEqual(await chat.poll(undefined), { replies: [], cursor: '' });
    assert.deepEqual(await chat.poll('12'), { replies: [], cursor: '12' });
    assert.deepEqual(http.requests, []);
  });
});
