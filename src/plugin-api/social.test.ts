import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CREDENTIAL_NAME, OAUTH_CREDENTIAL_PREFIX } from '../core/credentials.ts';
import type { JsonRecord } from '../core/guards.ts';
import { connectorDeps, socialDeps } from '../testing/adapter-deps.ts';
import { FakeCredentials } from '../testing/fake-credentials.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { FakeSocial } from '../testing/fake-social.ts';
import { chatDeclarationData, connectorDeclarationData, socialDeclarationData } from '../testing/manifests.ts';
import { recordingRunner } from '../testing/waking-host.ts';
import { isChatCredentialName } from './chat.ts';
import { connectorDeclarationProblems, defineConnector, defineSocialConnector, isConnectorDeclaration, type ConnectorDeclaration, type ConnectorDeps } from './connector.ts';
import { OUTBOUND_KINDS, outboundKeyPrefix } from './outbound.ts';
import { socialKeyName, type SocialDeps, type SocialPort, type SocialPost } from './social.ts';

/** The social declaration data, checked as the loader checks it. */
function socialDeclaration(over: Readonly<Record<string, unknown>> = {}): ConnectorDeclaration {
  const data = socialDeclarationData(over);
  assert.ok(isConnectorDeclaration(data), connectorDeclarationProblems(data).join('; '));
  return data;
}

/** #3933: the social kind, its port and the narrower deps a social connector gets. */
const FIXED = socialDeclaration();

/** A network each team picks its own server of: its host is the config's. */
const HOSTED = socialDeclaration({ configKeys: { instance: "the server's host", visibility: 'who sees a post' }, socialHosts: { configKey: 'instance' } });

const POST: SocialPost = { id: 'batch-1', text: 'Hello', media: [] };

const HOSTS_PROBLEM = 'its socialHosts must name each host its network is reached at, in lower case, or the one of its configKeys that holds the host';
const HOST_PROBLEM = 'must be the name of one host in lower case (social.example), with no scheme, port or path';

/** What configuring a social connector of `declaration` on `section` reported, handed its create, and built. */
interface Configured {
  readonly problems: readonly string[];
  /** The section its parseConfig saw. */
  readonly seen: JsonRecord | undefined;
  /** The deps its create was handed, undefined when it was never called. */
  readonly deps: SocialDeps | undefined;
  readonly port: SocialPort;
}

function configured(declaration: ConnectorDeclaration, section: JsonRecord, over: Partial<ConnectorDeps> = {}): Configured {
  let seen: JsonRecord | undefined;
  let deps: SocialDeps | undefined;
  const problems: string[] = [];
  const adapter = defineSocialConnector({
    declaration,
    parseConfig: (own) => {
      seen = own;
      return {};
    },
    create: (handed) => {
      deps = handed;
      return new FakeSocial();
    },
  });
  const port = adapter.configure(section, (key, problem) => problems.push(`${key} ${problem}`))(connectorDeps(over)).social;
  return { problems, seen, deps, port };
}

/** The deps `configured` handed the connector; the spec fails when it was never created. */
function handed(declaration: ConnectorDeclaration, section: JsonRecord, over: Partial<ConnectorDeps> = {}): SocialDeps {
  const { problems, deps } = configured(declaration, section, over);
  assert.deepEqual(problems, []);
  assert.ok(deps !== undefined, 'the connector was created');
  return deps;
}

describe('a social connector declaration (#3933)', () => {
  it('is of the social kind alone and names its hosts, or the config key that holds its host', () => {
    assert.deepEqual(connectorDeclarationProblems(socialDeclarationData()), []);
    assert.deepEqual(connectorDeclarationProblems(socialDeclarationData({ configKeys: { instance: 'the host' }, socialHosts: { configKey: 'instance' } })), []);
  });

  it('refuses a second kind, no hosts, a host key its config does not hold, and hosts on another kind', () => {
    for (const kind of ['tracker', 'codehost']) {
      const problems = connectorDeclarationProblems(socialDeclarationData({ kinds: ['social', kind] }));
      assert.ok(problems.includes('a social connector is of the social kind alone'), kind);
    }
    const wrong = [undefined, [], ['API.example.org'], ['https://api.example.org'], ['api.example.org:8443'], ['localhost'], ['127.0.0.1'], [7], {}, { configKey: 'instance' }, { configKey: 7 }];
    for (const socialHosts of wrong) {
      assert.deepEqual(connectorDeclarationProblems(socialDeclarationData({ socialHosts })), [HOSTS_PROBLEM], JSON.stringify(socialHosts));
    }
    const more = socialDeclarationData({ configKeys: { instance: 'the host' }, socialHosts: { configKey: 'instance', also: 'evil.example' } });
    assert.deepEqual(connectorDeclarationProblems(more), [HOSTS_PROBLEM]);
    assert.deepEqual(connectorDeclarationProblems(connectorDeclarationData({ socialHosts: ['api.example.org'] })), ['its socialHosts are only for a social connector']);
    assert.deepEqual(connectorDeclarationProblems(chatDeclarationData({ socialHosts: ['api.example.org'] })), ['its socialHosts are only for a social connector']);
  });
});

describe('defineSocialConnector (#3933)', () => {
  it('hands its create no program runner and no credential store, only one key, its hosts, http, scanner and environment', () => {
    const deps = handed(FIXED, {}, { run: recordingRunner([]) });
    assert.deepEqual(Object.keys(deps).sort(), ['env', 'hosts', 'http', 'key', 'scanner']);
    assert.deepEqual(Object.keys(deps.key).sort(), ['name', 'read']);
    assert.deepEqual(deps.hosts, ['api.network.example']);
  });

  it('fails a request to any other host unsent, and sends one to its own', async () => {
    const http = new FakeHttp();
    const deps = handed(FIXED, {}, { http });
    for (const url of ['https://evil.example/x', 'https://api.network.example.evil.example/x', 'https://api.network.example:8443/x', 'not a url']) {
      assert.deepEqual(await deps.http.send({ method: 'GET', url }), { kind: 'failed', reason: 'the social connector may reach only api.network.example' }, url);
    }
    assert.equal(http.requests.length, 0, 'nothing reached the client');
    await deps.http.send({ method: 'POST', url: 'https://api.network.example/posts', body: '{}' });
    assert.equal(http.requests.length, 1);
  });

  it('reads the one key named after it', async () => {
    const store = new FakeCredentials().saves('teamrig-social-some-network', 'own').saves('teamrig-chat-some-network', 'chat');
    const { key } = handed(FIXED, {}, { credentials: store });
    assert.equal(key.name, 'teamrig-social-some-network');
    assert.deepEqual(await key.read(), { kind: 'found', secret: 'own' });
    assert.deepEqual(store.reads, ['teamrig-social-some-network']);
  });

  it('is the only way to make a social connector: defineConnector refuses the social kind', () => {
    assert.throws(() => defineConnector({ declaration: FIXED, parseConfig: () => ({}), create: () => ({}) }), /made by defineSocialConnector/);
  });

  it('reports a key its declaration does not list', () => {
    const { problems } = configured(FIXED, { extra: 1 });
    assert.deepEqual(problems, ['extra is no key of the Some Network connector; it takes none']);
  });
});

describe('a social connector whose host the config names (#3933)', () => {
  it('reaches that host alone, with the key saved for it', async () => {
    const http = new FakeHttp();
    const store = new FakeCredentials().saves('teamrig-social-some-network.a.example', 'for a').saves('teamrig-social-some-network', 'for none');
    const deps = handed(HOSTED, { instance: 'a.example' }, { http, credentials: store });
    assert.deepEqual(deps.hosts, ['a.example']);
    assert.equal(deps.key.name, 'teamrig-social-some-network.a.example');
    assert.deepEqual(await deps.key.read(), { kind: 'found', secret: 'for a' });
    assert.equal((await deps.http.send({ method: 'GET', url: 'https://b.example/x' })).kind, 'failed');
    assert.equal(http.requests.length, 0);
  });

  it("never reads one host's key for another, a longer name that starts alike included", async () => {
    const store = new FakeCredentials().saves('teamrig-social-some-network.a.example', 'for a');
    for (const instance of ['b.example', 'a.example.evil', 'evil.a.example']) {
      assert.deepEqual(await handed(HOSTED, { instance }, { credentials: store }).key.read(), { kind: 'missing' }, instance);
    }
  });

  it("keeps the host's key from its parseConfig: core reads it, and hands the host over", () => {
    const { seen, problems } = configured(HOSTED, { instance: 'a.example', visibility: 'public' });
    assert.deepEqual(seen, { visibility: 'public' });
    assert.deepEqual(problems, []);
  });

  it('is never created with no host set, which is no config problem: its port says which key to set', async () => {
    const store = new FakeCredentials();
    const { problems, deps, port } = configured(HOSTED, {}, { credentials: store });
    const reason = 'connectors.some-network.instance is not set: it names the host to post to';
    assert.deepEqual(problems, []);
    assert.equal(deps, undefined);
    assert.deepEqual(port.problems(POST), [reason]);
    assert.deepEqual(await port.check(), { kind: 'failed', reason });
    assert.deepEqual(await port.publish(POST), { kind: 'failed', reason });
    assert.deepEqual(store.reads, []);
  });

  it('reports a host that is no public host name, and is not created on one', () => {
    for (const instance of ['', 'A.example', 'https://a.example', 'a.example/x', 'a.example:8443', 'a.example.', 'localhost', '127.0.0.1', 7, null, ['a.example']]) {
      const { problems, deps } = configured(HOSTED, { instance });
      assert.deepEqual(problems, [`instance ${HOST_PROBLEM}`], JSON.stringify(instance));
      assert.equal(deps, undefined);
    }
  });

  it('reports a host too long for the name of its key', () => {
    const instance = `${'a'.repeat(60)}.${'b'.repeat(60)}.example`;
    const { problems, deps } = configured(HOSTED, { instance });
    assert.equal(CREDENTIAL_NAME.test(socialKeyName('some-network', instance)), false);
    assert.deepEqual(problems, [`instance is too long a host name: no key can be saved as teamrig-social-some-network.${instance}`]);
    assert.equal(deps, undefined);
  });
});

describe('the names of the keys teamrig hands connectors (#3933)', () => {
  it('start apart for every kind, so no connector reads the key of another kind', () => {
    const starts = [...OUTBOUND_KINDS.map((kind) => outboundKeyPrefix(kind, '')), OAUTH_CREDENTIAL_PREFIX];
    assert.deepEqual(starts, ['teamrig-chat-', 'teamrig-social-', 'teamrig-jira-oauth-']);
    for (const one of starts) {
      for (const other of starts) {
        assert.equal(one !== other && one.startsWith(other), false, `${one} starts with ${other}`);
      }
    }
  });

  it('are never shared by a chat and a social connector of one id', () => {
    for (const name of [socialKeyName('x'), socialKeyName('x', 'a.example')]) {
      assert.equal(isChatCredentialName('x', name), false, name);
    }
  });
});

describe('the fake social connector', () => {
  it('publishes each post at the next address, answers as set, and counts every attempt', async () => {
    const social = new FakeSocial().answersNext({ kind: 'unknown', reason: 'no answer after the request left' });
    assert.deepEqual(await social.publish(POST), { kind: 'unknown', reason: 'no answer after the request left' });
    assert.deepEqual(await social.publish({ ...POST, id: 'batch-2' }), { kind: 'published', url: 'https://network.example/posts/1' });
    assert.deepEqual(social.attempts.map((post) => post.id), ['batch-1', 'batch-2']);
    assert.deepEqual(social.published.map((post) => post.id), ['batch-2']);
  });

  it('checks ready and fits every post, until a spec says otherwise', async () => {
    const social = new FakeSocial();
    assert.deepEqual(await social.check(), { kind: 'ready', account: 'some-account' });
    assert.deepEqual(social.problems(), []);
    social.checksAs({ kind: 'key-missing', name: 'teamrig-social-x' }).fitsNot('is too long');
    assert.deepEqual(await social.check(), { kind: 'key-missing', name: 'teamrig-social-x' });
    assert.deepEqual(social.problems(), ['is too long']);
    assert.equal(social.checks, 2);
  });

  it('builds through socialDeps as the loader would hand them', () => {
    assert.deepEqual(socialDeps(FIXED).hosts, ['api.network.example']);
    assert.equal(socialDeps(HOSTED, { instance: 'a.example' }).key.name, 'teamrig-social-some-network.a.example');
  });
});
