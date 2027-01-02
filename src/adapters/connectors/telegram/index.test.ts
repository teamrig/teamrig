import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { connectorAdapterProblems } from '../../../plugin-api/index.ts';
import { connectorDeps, portsOf } from '../../../testing/adapter-deps.ts';
import { FakeCredentials } from '../../../testing/fake-credentials.ts';
import { FakeHttp } from '../../../testing/fake-http.ts';
import { declaration } from './declaration.ts';
import adapter from './index.ts';

describe('the Telegram adapter (T5809)', () => {
  it('enters through defineChatConnector with its declaration, and builds a chat port alone', () => {
    assert.equal(adapter.declaration, declaration);
    assert.deepEqual(connectorAdapterProblems(adapter), []);
    assert.deepEqual(Object.keys(portsOf(adapter, connectorDeps(), { chat: 42 })), ['chat']);
  });

  it('sends to the chat its section names, through the HTTP client and the credential store it is handed', async () => {
    const http = new FakeHttp().answers('POST', 'https://api.telegram.org/bot123:the-token/sendMessage', 200, '{"ok":true,"result":{"message_id":7}}');
    const credentials = new FakeCredentials().saves('teamrig-chat-telegram', '123:the-token');
    const { chat } = portsOf(adapter, connectorDeps({ http, credentials }), { chat: '42' });
    assert.ok(chat !== undefined);
    assert.deepEqual(await chat.send({ text: 'Hi', marks: [] }), { kind: 'sent', messageIds: ['7'] });
    const [request] = http.requests;
    assert.ok(request !== undefined && 'body' in request && request.body !== undefined);
    const body: unknown = JSON.parse(request.body);
    assert.deepEqual(body, { chat_id: 42, text: 'Hi', link_preview_options: { is_disabled: true } });
  });

  it('reports a key of its section it does not take beside the one it misses', () => {
    const keys: string[] = [];
    adapter.configure({ token: 'x' }, (key) => keys.push(key));
    assert.deepEqual(keys, ['token', 'chat']);
  });
});
