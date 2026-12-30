import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { secretScanner } from '../../../testing/adapter-deps.ts';
import { FakeHttp } from '../../../testing/fake-http.ts';
import { DEFAULT_WAIT_SECONDS, MastodonClient, type MastodonAnswer } from './client.ts';

const HOST = 'social.example';
const URL_OF_IT = `https://${HOST}/api/it`;
const SECRET = 'the-saved-key';
const NOW = Date.parse('2026-12-01T10:00:00.000Z');

function clientOver(http: FakeHttp): MastodonClient {
  return new MastodonClient(http, HOST, SECRET, secretScanner(), () => NOW);
}

/** What the client makes of one answer of the server. */
function read(status: number, body = '', headers: Readonly<Record<string, string>> = {}): Promise<MastodonAnswer> {
  return clientOver(new FakeHttp().answers('GET', URL_OF_IT, status, body, headers)).get('/api/it');
}

describe('MastodonClient (#3933)', () => {
  it('signs each request with the key, and sends a form as one', async () => {
    const http = new FakeHttp().answers('POST', URL_OF_IT, 200, '{"id":"1"}');
    const answer = await clientOver(http).postForm('/api/it', new URLSearchParams({ status: 'a & b' }), { 'idempotency-key': 'one' });
    assert.deepEqual(answer, { kind: 'ok', status: 200, body: { id: '1' } });
    assert.deepEqual(http.requests, [
      {
        method: 'POST',
        url: URL_OF_IT,
        headers: { authorization: `Bearer ${SECRET}`, accept: 'application/json', 'idempotency-key': 'one', 'content-type': 'application/x-www-form-urlencoded' },
        body: 'status=a+%26+b',
      },
    ]);
  });

  it('reads each status to its end', async () => {
    const kinds: Record<number, string> = {};
    for (const status of [200, 302, 401, 403, 404, 413, 422, 429, 500, 502, 503]) {
      kinds[status] = (await read(status, '{}')).kind;
    }
    assert.deepEqual(kinds, {
      200: 'ok',
      302: 'not-taken',
      401: 'key-refused',
      403: 'key-refused',
      404: 'not-taken',
      413: 'refused',
      422: 'refused',
      429: 'limited',
      500: 'unsure',
      502: 'unsure',
      503: 'unsure',
    });
  });

  it('is unsure of a request with no answer, and of an answer that is no JSON object', async () => {
    const http = new FakeHttp().failsOn('GET', URL_OF_IT, 'the server did not answer within 5 ms');
    assert.deepEqual(await clientOver(http).get('/api/it'), { kind: 'unsure', reason: `${HOST} gave no answer: the server did not answer within 5 ms` });
    for (const body of ['', '<html>', '[]']) {
      assert.equal((await read(200, body)).kind, 'unsure', body);
    }
  });

  it('reads how long to wait from Retry-After, else from the time the limit resets, else as the docs count it', async () => {
    const waits: readonly (readonly [Readonly<Record<string, string>>, number])[] = [
      [{ 'retry-after': '90' }, 90],
      [{ 'retry-after': '0' }, 1],
      [{ 'x-ratelimit-reset': '2026-12-01T10:02:00.500Z' }, 121],
      [{ 'x-ratelimit-reset': '2026-12-01T09:00:00Z' }, 1],
      [{ 'retry-after': 'soon', 'x-ratelimit-reset': 'later' }, DEFAULT_WAIT_SECONDS],
      [{}, DEFAULT_WAIT_SECONDS],
    ];
    for (const [headers, seconds] of waits) {
      assert.deepEqual(await read(429, '', headers), { kind: 'limited', seconds }, JSON.stringify(headers));
    }
  });

  it("quotes the server's error as one short line that never holds the key", async () => {
    const said = JSON.stringify({ error: `Bad\n\u001b[31mtoken ${SECRET}` });
    assert.deepEqual(await read(422, said), { kind: 'refused', reason: `${HOST} answered 422: Bad [31mtoken [the key]` });
    const long = await read(422, JSON.stringify({ error: `${'no '.repeat(65)}${SECRET}` }));
    assert.ok(long.kind === 'refused');
    assert.ok(long.reason.endsWith('...'), 'it is cut');
    assert.equal(long.reason.includes(SECRET.slice(0, 5)), false, 'no start of the key is left by the cut');
  });
});
