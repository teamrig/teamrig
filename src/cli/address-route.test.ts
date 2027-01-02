import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import {
  defineChatConnector,
  defineConnector,
  isConnectorDeclaration,
  type ConnectorAdapter,
  type ConnectorDeclaration,
  type ConnectorDeps,
  type ConnectorPorts,
} from '../plugin-api/index.ts';
import { testConfig } from '../testing/config.ts';
import { FakeCredentials, TEST_OWNERS } from '../testing/fake-credentials.ts';
import { FakeHttp } from '../testing/fake-http.ts';
import { FakeIssueHost } from '../testing/fake-issue-host.ts';
import { chatDeclarationData, connectorDeclarationData } from '../testing/manifests.ts';
import { codeHostOnly, trackerOnly } from '../testing/split-hosts.ts';
import { routeOf, type RouteWorld, type Routing } from './address-route.ts';
import type { HostRuntime } from './issue-hosts.ts';

/** A runtime whose programs refuse to run and whose HTTP client answers nothing: a route reads no host. */
const RUNTIME: HostRuntime = {
  run: () => Promise.reject(new Error('no program runs here')),
  http: new FakeHttp(),
  credentials: new FakeCredentials().savesTokensFor(TEST_OWNERS),
  env: { HOME: '/own' },
};

function declared(data: Record<string, unknown>): ConnectorDeclaration {
  assert.ok(isConnectorDeclaration(data), JSON.stringify(data));
  return data;
}

/** A connector whose places are `owner/name`, read under its own prefix, as its section's `places` lists them. */
function connector(id: string, name: string, refPrefix: string, ports: ConnectorPorts): ConnectorAdapter {
  const declaration = declared(connectorDeclarationData({ id, name, refPrefix, configKeys: { places: 'the places it works in' } }));
  const bare = (text: string): string => (text.startsWith(refPrefix) ? text.slice(refPrefix.length) : '');
  const itemOf = (text: string): { repo: string; number: number } | undefined => {
    const [, repo, number] = /^([a-z]+\/[a-z]+)#([0-9]+)$/.exec(bare(text)) ?? [];
    return repo === undefined || number === undefined ? undefined : { repo, number: Number(number) };
  };
  return defineConnector({
    declaration,
    parseConfig: (section, report) => {
      const places: unknown = section['places'] ?? [];
      if (!Array.isArray(places)) {
        report('places', 'must be a list');
        return [];
      }
      return places.filter((place) => typeof place === 'string');
    },
    create: (_deps, places) => ({
      ...ports,
      targets: places,
      refs: { refOf: ({ repo, number }) => `${refPrefix}${repo}#${String(number)}`, parseRef: itemOf, pageOf: () => undefined },
      places: { addressOf: (repo) => `${refPrefix}${repo}`, parseAddress: (text) => /^[a-z]+\/[a-z]+$/.exec(bare(text))?.[0] },
    }),
  });
}

const FAKE = new FakeIssueHost();
const TRACKER = { tracker: trackerOnly(FAKE) };
const ONE = connector('one', 'One', 'one:', { ...TRACKER, codeHost: codeHostOnly(FAKE) });
const TWO = connector('two', 'Two', 'two:', TRACKER);
const CHAT: ConnectorAdapter = defineChatConnector({
  declaration: declared(chatDeclarationData({ id: 'talk', name: 'Talk', refPrefix: 'talk:' })),
  parseConfig: () => undefined,
  create: () => assert.fail('a route builds no chat port'),
});
const ADAPTERS: readonly ConnectorAdapter[] = [ONE, TWO, CHAT];

/** A world over the fakes, whose team config holds `connectors`; `loaded` keeps the id of each connector it built. */
function worldOf(connectors: RouteWorld['config']['connectors'], adapters = ADAPTERS): RouteWorld & { readonly loaded: string[] } {
  const loaded: string[] = [];
  return {
    team: 'shop',
    config: { github: testConfig().github, connectors },
    runtime: RUNTIME,
    scanner: new SecretScanner(),
    declarations: adapters.map(({ declaration }) => declaration),
    load: (id) => {
      loaded.push(id);
      const value = adapters.find(({ declaration }) => declaration.id === id);
      return Promise.resolve(value === undefined ? { kind: 'refused', id, notices: ['it is not here'] } : { kind: 'loaded', id, value });
    },
    loaded,
  };
}

/** The connector and target of a route; a refusal fails, showing its reason. */
function leadsTo(routing: Routing): unknown {
  assert.ok(routing.kind === 'routed', routing.kind === 'refused' ? routing.reason : '');
  return { id: routing.id, target: routing.target };
}

const BOTH = { one: { places: ['acme/web'] }, two: { places: ['acme/api'] } };
const BROKEN_TWO = { one: { places: ['acme/web'] }, two: { places: 'acme/api' } };

describe('routeOf, an address with its prefix', () => {
  it('leads an item and a place to the connector the prefix belongs to, and builds no other (T7831)', async () => {
    const world = worldOf(BOTH);
    assert.deepEqual(leadsTo(await routeOf('two:acme/api#7', world)), { id: 'two', target: { kind: 'item', repo: 'acme/api', number: 7 } });
    assert.deepEqual(leadsTo(await routeOf(' two:acme/api ', world)), { id: 'two', target: { kind: 'place', repo: 'acme/api' } });
    assert.deepEqual(world.loaded, ['two', 'two']);
  });

  it('hands over the ports of the connector it leads to, a tracker with no code host among them (T7831)', async () => {
    const viewer = { kind: 'found', login: 'two-bot' } as const;
    const two = connector('two', 'Two', 'two:', { tracker: trackerOnly(new FakeIssueHost().runsAs(viewer)) });
    const world = worldOf(BOTH, [ONE, two]);
    const toOne = await routeOf('one:acme/web', world);
    const toTwo = await routeOf('two:acme/api', world);
    assert.ok(toOne.kind === 'routed' && toTwo.kind === 'routed');
    assert.notEqual(toOne.ports.codeHost, undefined);
    // The core wraps each tracker to check its text, so a call that reaches the connector's own shows it, not identity.
    assert.deepEqual(await toTwo.ports.tracker?.viewer('acme/api'), viewer);
    assert.equal(toTwo.ports.codeHost, undefined);
  });

  it("builds the connector for the team, its posts stamped as the team's config says (T7831)", async () => {
    const given: ConnectorDeps[] = [];
    const watched: ConnectorAdapter = {
      ...ONE,
      configure: (section, report) => {
        const build = ONE.configure(section, report);
        return (deps) => {
          given.push(deps);
          return build(deps);
        };
      },
    };
    const world = worldOf(BOTH, [watched]);
    for (const stamp of [true, false]) {
      await routeOf('one:acme/web', { ...world, config: { ...world.config, github: { ...world.config.github, stamp } } });
    }
    assert.deepEqual(given.map(({ team, stamp }) => ({ team, stamp })), [{ team: 'shop', stamp: true }, { team: 'shop', stamp: false }]);
  });

  it("leads on past a mistake in another connector's section (T7831)", async () => {
    assert.deepEqual(leadsTo(await routeOf('one:acme/web', worldOf(BROKEN_TWO))), { id: 'one', target: { kind: 'place', repo: 'acme/web' } });
  });

  it('refuses what it cannot lead anywhere, saying why (T7831)', async () => {
    const cases: readonly (readonly [string, RouteWorld['config']['connectors'], string])[] = [
      ['six:acme/web', BOTH, "six:acme/web: no connector's addresses start with six:; an address here starts with one: or two:"],
      ['ONE:acme/web', BOTH, "ONE:acme/web: no connector's addresses start with ONE:; an address here starts with one: or two:"],
      ['two:acme/api', { one: BOTH.one }, 'two:acme/api: the team config does not use Two; an address here starts with one:'],
      ['two:acme/api', { talk: {} }, 'two:acme/api: the team config does not use Two; it names no connector an address can lead to'],
      ['talk:acme/web', { ...BOTH, talk: {} }, 'talk:acme/web: Talk is a chat app, and holds no item or place a command can be addressed to'],
      ['one:web', BOTH, 'one:web names no item or place of One'],
      ['one:acme/api#7', BOTH, 'one:acme/api#7 is at no place the team config lists for One: it lists one:acme/web'],
      ['one:acme/web', { one: {} }, 'one:acme/web is at no place the team config lists for One: it lists none'],
      ['two:acme/api', BROKEN_TWO, 'connectors.two.places must be a list'],
    ];
    for (const [address, connectors, reason] of cases) {
      assert.deepEqual(await routeOf(address, worldOf(connectors)), { kind: 'refused', reason });
    }
  });

  it("fails, and does not refuse, when the connector's adapter does not load, since no caller asked wrongly (T7831)", async () => {
    const world = { ...worldOf(BOTH, []), declarations: [ONE.declaration] };
    await assert.rejects(routeOf('one:acme/web', world), { name: 'HostAdapterError', message: 'the one connector gave no host: it is not here' });
  });
});

describe('routeOf, a bare address', () => {
  it('leads to the only connector that lists its place, whatever their order (T7831)', async () => {
    assert.deepEqual(leadsTo(await routeOf('acme/web#7', worldOf(BOTH))), { id: 'one', target: { kind: 'item', repo: 'acme/web', number: 7 } });
    assert.deepEqual(leadsTo(await routeOf('acme/api', worldOf(BOTH))), { id: 'two', target: { kind: 'place', repo: 'acme/api' } });
  });

  it('is refused with both full forms when two connectors list its place (T7831)', async () => {
    const world = worldOf({ one: { places: ['acme/web'] }, two: { places: ['acme/web'] } });
    assert.deepEqual(await routeOf('acme/web#7', world), {
      kind: 'refused',
      reason: 'acme/web#7 is an address of more than one connector: write one:acme/web#7 or two:acme/web#7',
    });
  });

  it('is refused while a connector that may list it too cannot be built, with the full form that works (T7831)', async () => {
    assert.deepEqual(await routeOf('acme/web#7', worldOf(BROKEN_TWO)), {
      kind: 'refused',
      reason: 'connectors.two.places must be a list; until that is fixed, write acme/web#7 in full: one:acme/web#7',
    });
    assert.deepEqual(await routeOf('acme/api', worldOf(BROKEN_TWO)), { kind: 'refused', reason: 'connectors.two.places must be a list' });
    const missing = { ...worldOf(BOTH, [ONE]), declarations: [ONE.declaration, TWO.declaration] };
    assert.deepEqual(await routeOf('acme/web', missing), {
      kind: 'refused',
      reason: 'the two connector gave no host: it is not here; until that is fixed, write acme/web in full: one:acme/web',
    });
  });

  it('is refused, with every listed place, when no connector lists its place or reads it (T7831)', async () => {
    for (const address of ['acme/other#7', 'T12', '']) {
      assert.deepEqual(await routeOf(address, worldOf(BOTH)), {
        kind: 'refused',
        reason: `${address} names no item or place the team config lists: it lists one:acme/web, two:acme/api`,
      });
    }
    assert.deepEqual(await routeOf('acme/web', worldOf({})), { kind: 'refused', reason: 'acme/web names no item or place the team config lists: it lists none' });
  });

  it('never asks a chat connector (T7831)', async () => {
    const world = worldOf({ ...BOTH, talk: {} });
    await routeOf('acme/web', world);
    assert.deepEqual(world.loaded, ['one', 'two']);
  });
});

describe('routeOf over the connectors teamrig ships', () => {
  const config = testConfig({ github: { repos: ['acme/web'] }, connectors: { jira: { site: 'acme', projects: ['ENG'] } } });
  const world: RouteWorld = { team: 'shop', config, runtime: RUNTIME, scanner: new SecretScanner() };

  it('leads GitHub and Jira addresses, full and bare, to their own connector (T7831)', async () => {
    const web = { id: 'github', target: { kind: 'item', repo: 'acme/web', number: 7 } };
    assert.deepEqual(leadsTo(await routeOf('gh:acme/web#7', world)), web);
    assert.deepEqual(leadsTo(await routeOf('Acme/Web#7', world)), web);
    const [eng] = (await routeOf('jira:ENG', world).then((routing) => (routing.kind === 'routed' ? routing.ports.targets : undefined))) ?? [];
    assert.ok(eng !== undefined);
    assert.deepEqual(leadsTo(await routeOf('jira:ENG', world)), { id: 'jira', target: { kind: 'place', repo: eng } });
    assert.deepEqual(leadsTo(await routeOf('ENG-12', world)), { id: 'jira', target: { kind: 'item', repo: eng, number: 12 } });
  });

  it('refuses a repository and a project the team config does not list (T7831)', async () => {
    assert.deepEqual(await routeOf('gh:acme/other', world), { kind: 'refused', reason: 'gh:acme/other is at no place the team config lists for GitHub: it lists gh:acme/web' });
    assert.deepEqual(await routeOf('jira:OPS-3', world), { kind: 'refused', reason: 'jira:OPS-3 is at no place the team config lists for Jira: it lists jira:ENG' });
  });
});
