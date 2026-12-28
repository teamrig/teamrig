import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { secretScanner } from '../../../testing/adapter-deps.ts';
import { FakeHttp } from '../../../testing/fake-http.ts';
import { BotClient, isTokenShaped, type ApiAnswer } from './client.ts';

/** A made-up bot's token: its id, then its secret half. */
const BOT = ['123', 'the-token'].join(':');
const GET_ME = `https://api.telegram.org/bot${BOT}/getMe`;
const LEFT_OUT = 'its words are left out, as they held an address';

/** What `getMe` came to when the app answered `status` with `body`. */
function answered(status: number, body: string): Promise<ApiAnswer> {
  return new BotClient(new FakeHttp().answers('POST', GET_ME, status, body), secretScanner(['hush-\\d+'])).call(BOT, 'getMe', {});
}

/** What `getMe` came to when the request failed with `reason`. */
function failed(reason: string): Promise<ApiAnswer> {
  return new BotClient(new FakeHttp().failsOn('POST', GET_ME, reason), secretScanner(['hush-\\d+'])).call(BOT, 'getMe', {});
}

function refusal(description: string): string {
  return JSON.stringify({ ok: false, error_code: 400, description });
}

describe('the Bot API client (T5809)', () => {
  it("posts the payload as JSON to the method's address under the bot's token", async () => {
    const url = `https://api.telegram.org/bot${BOT}/sendMessage`;
    const http = new FakeHttp().answers('POST', url, 200, '{"ok":true,"result":{"message_id":7}}');
    const answer = await new BotClient(http, secretScanner()).call(BOT, 'sendMessage', { chat_id: 42, text: 'Hi' });
    assert.deepEqual(answer, { kind: 'ok', result: { message_id: 7 } });
    assert.deepEqual(http.requests, [{ method: 'POST', url, headers: { 'content-type': 'application/json' }, body: '{"chat_id":42,"text":"Hi"}' }]);
  });

  it("reads any 4xx as the app's no, with its words when it gave some", async () => {
    assert.deepEqual(await answered(400, refusal('Bad Request: chat not found')), { kind: 'refused', status: 400, reason: 'it answered 400: Bad Request: chat not found' });
    for (const body of ['', 'not json', '[]', '{"ok":false}', '{"description":7}']) {
      assert.deepEqual(await answered(403, body), { kind: 'refused', status: 403, reason: 'it answered 403' }, body);
    }
  });

  it('keeps the wait a 429 names, and none that is no wait', async () => {
    const limited = (wait: unknown): string => JSON.stringify({ ok: false, parameters: { retry_after: wait } });
    assert.deepEqual(await answered(429, limited(12)), { kind: 'refused', status: 429, reason: 'it answered 429', retryAfter: 12 });
    for (const wait of [0, -3, '12', null]) {
      assert.deepEqual(await answered(429, limited(wait)), { kind: 'refused', status: 429, reason: 'it answered 429' }, JSON.stringify(wait));
    }
  });

  it('reads a server error, and a 200 that does not say ok, as no answer', async () => {
    for (const [status, body] of [[500, refusal('Internal')], [502, '<html>'], [302, ''], [200, ''], [200, '{"ok":false}'], [200, '{"ok":"true"}'], [200, '[]']] as const) {
      assert.deepEqual(await answered(status, body), { kind: 'none', reason: `it answered ${status} with nothing that says what came of the request` }, `${status} ${body}`);
    }
  });

  it('says why a request got no answer', async () => {
    assert.deepEqual(await failed('timed out after 30 s'), { kind: 'none', reason: 'timed out after 30 s' });
  });

  it('leaves out words that hold the token, its secret half or any address', async () => {
    for (const words of [`no route to ${GET_ME}`, `bad ${BOT}`, 'bad the-token here', 'see https://example.com/x']) {
      assert.deepEqual(await failed(words), { kind: 'none', reason: LEFT_OUT }, words);
      assert.deepEqual(await answered(400, refusal(words)), { kind: 'refused', status: 400, reason: `it answered 400: ${LEFT_OUT}` }, words);
    }
  });

  it("redacts a secret of the team's own patterns from the words it passes on", async () => {
    for (const answer of [await failed('it said hush-12 twice'), await answered(400, refusal('it said hush-12 twice'))]) {
      assert.ok(answer.kind !== 'ok');
      assert.match(answer.reason, /it said \[redacted .*\] twice$/);
      assert.doesNotMatch(answer.reason, /hush-12/);
    }
  });

  it("takes as a token only a bot's id, one colon and characters that leave the address as it is", () => {
    assert.ok(isTokenShaped('123456:AbC_d-9'));
    for (const text of ['', ' ', '12 3', '123:a/b', '123:a?b', '123:a#b', '123:a%2F', '123:a\n', '../getMe', '123:é', '123456', '123:', ':abc', '123:a:b', 'a1:b', 'abcDEF-9']) {
      assert.equal(isTokenShaped(text), false, JSON.stringify(text));
    }
  });
});
