import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeHttp } from '../testing/fake-http.ts';
import { httpHeldTo, outboundKeyPrefix } from './outbound.ts';

describe('outboundKeyPrefix', () => {
  it('starts with teamrig, then the kind, then the connector id', () => {
    assert.equal(outboundKeyPrefix('chat', 'some-app'), 'teamrig-chat-some-app');
  });
});

describe('httpHeldTo', () => {
  it('sends a request to a listed host, whatever the case either is written in', async () => {
    const http = new FakeHttp().answers('GET', 'https://API.app.example/me', 200, 'ok');
    const held = httpHeldTo('chat', http, ['api.APP.example']);
    assert.deepEqual(await held.send({ method: 'GET', url: 'https://API.app.example/me' }), { kind: 'answered', status: 200, headers: {}, body: 'ok' });
  });

  it('fails a request to any other host unsent, naming the kind and its hosts', async () => {
    const http = new FakeHttp();
    const held = httpHeldTo('chat', http, ['api.app.example', 'files.app.example']);
    // The listed host as the user name of a URL whose host is another.
    const asUserName = new URL('https://evil.example/');
    asUserName.username = 'api.app.example';
    for (const url of ['https://evil.example/', 'https://api.app.example.evil.example/', asUserName.href, 'not a url']) {
      assert.deepEqual(await held.send({ method: 'GET', url }), { kind: 'failed', reason: 'the chat connector may reach only api.app.example, files.app.example' }, url);
    }
    assert.deepEqual(http.requests, []);
  });
});
