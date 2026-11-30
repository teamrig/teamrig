import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { defineChatConnector, type ConnectorDeclaration } from '../plugin-api/index.ts';
import { connectorDeps } from '../testing/adapter-deps.ts';
import { FakeChat } from '../testing/fake-chat.ts';
import { chatDeclarationData } from '../testing/manifests.ts';
import { chatPortsOf, NO_CHATS } from './chat-ports.ts';
import { importModule, type ModuleImporter } from './loader.ts';

/** #2473: the table's `local` connector stands in for a chat app, so the loader's own checks run on it. */
const fake = new FakeChat();
const chatAdapter = defineChatConnector({
  declaration: chatDeclarationData({ id: 'local', configKeys: { room: 'the room notices go to' } }) as unknown as ConnectorDeclaration,
  parseConfig: (section, report) => {
    if (section['room'] !== undefined && typeof section['room'] !== 'string') {
      report('room', 'is not text');
    }
    return {};
  },
  create: () => fake,
});
const importer: ModuleImporter = (specifier) => (specifier.includes('/connectors/local/') ? Promise.resolve({ default: chatAdapter }) : importModule(specifier));

describe('chatPortsOf (#2473)', () => {
  it("builds each chat connector section's port and leaves a tracker's section alone", async () => {
    const built = await chatPortsOf({ connectors: { local: {}, jira: {} } }, connectorDeps(), importer);
    assert.deepEqual(Object.keys(built.ports), ['local']);
    assert.equal(built.ports['local'], fake);
    assert.deepEqual(built.problems, []);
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
});
