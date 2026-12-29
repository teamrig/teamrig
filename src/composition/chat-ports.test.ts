import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { defineChatConnector, isConnectorDeclaration } from '../plugin-api/index.ts';
import { connectorDeps } from '../testing/adapter-deps.ts';
import { FakeChat } from '../testing/fake-chat.ts';
import { chatDeclarationData } from '../testing/manifests.ts';
import { chatPortsOf, NO_CHATS, shippedChats } from './chat-ports.ts';
import { importModule, type ModuleImporter } from './loader.ts';

/** #2473: the table's `local` connector stands in for a chat app, so the loader's own checks run on it. */
const fake = new FakeChat();
const declaration = chatDeclarationData({ id: 'local', configKeys: { room: 'the room notices go to' } });
assert.ok(isConnectorDeclaration(declaration));
const chatAdapter = defineChatConnector({
  declaration,
  parseConfig: (section, report) => {
    if (section['room'] !== undefined && typeof section['room'] !== 'string') {
      report('room', 'is not text');
    }
    return {};
  },
  create: () => fake,
});
const importer: ModuleImporter = (specifier) => {
  if (specifier.includes('/connectors/local/')) {
    return Promise.resolve(specifier.endsWith('declaration.ts') ? { declaration: chatAdapter.declaration } : { default: chatAdapter });
  }
  return importModule(specifier);
};

describe('chatPortsOf (#2473)', () => {
  it("builds each chat connector section's port and leaves a tracker's section alone", async () => {
    const built = await chatPortsOf({ connectors: { local: {}, jira: {} } }, connectorDeps(), importer);
    assert.deepEqual(Object.keys(built.ports), ['local']);
    assert.deepEqual(await built.ports['local']?.send({ text: 'a notice', marks: [] }), { kind: 'sent', messageIds: ['1'] });
    assert.deepEqual(fake.texts(), ['a notice']);
    assert.deepEqual(built.problems, []);
  });

  it('checks that each reply it polls is held, naming the connector', async () => {
    const loose = Object.assign(new FakeChat(), { poll: () => Promise.resolve({ replies: [{ text: 'bare words' }], cursor: '1' }) });
    const adapter = defineChatConnector({ declaration: chatAdapter.declaration, parseConfig: () => ({}), create: () => loose });
    const built = await chatPortsOf({ connectors: { local: {} } }, connectorDeps(), (specifier) =>
      specifier.includes('/connectors/local/') && !specifier.endsWith('declaration.ts') ? Promise.resolve({ default: adapter }) : importer(specifier),
    );
    await assert.rejects(built.ports['local']?.poll(undefined) ?? Promise.resolve(), { message: `the ${chatAdapter.declaration.name} connector gave a reply's text it did not hold: it must pass each text it reads through outsideText` });
  });

  it('leaves out a section with a problem, naming the key and never its value', async () => {
    const built = await chatPortsOf({ connectors: { local: { room: 42 } } }, connectorDeps(), importer);
    assert.deepEqual(built.ports, {});
    assert.deepEqual(built.problems, ['chat connector local not started: its section has problems (room: is not text)']);
  });

  it('skips an id no adapter answers to: the config check reports it', async () => {
    assert.deepEqual(await chatPortsOf({ connectors: { nowhere: {} } }, connectorDeps(), importer), { ports: {}, problems: [] });
  });

  it('NO_CHATS names none and builds none', async () => {
    assert.deepEqual(await NO_CHATS.ids({ connectors: { local: {} } }), []);
    assert.deepEqual(await NO_CHATS.ports({ connectors: { local: {} } }, connectorDeps()), { ports: {}, problems: [] });
  });

  it('shippedChats names the chat connectors from their declarations and builds only those', async () => {
    const source = shippedChats(importer);
    const config = { connectors: { local: {}, jira: {} } };
    assert.deepEqual(await source.ids(config), ['local']);
    const built = await source.ports(config, connectorDeps());
    assert.deepEqual(Object.keys(built.ports), ['local']);
  });
});
