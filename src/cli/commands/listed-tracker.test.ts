import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GITHUB_REPOS_HOST } from '../../issues/host.ts';
import { withStampFooter } from '../../core/stamp.ts';
import { testConfig } from '../../testing/config.ts';
import { FakeCredentials, TEST_OWNERS } from '../../testing/fake-credentials.ts';
import { FakeGh, sentBody } from '../../testing/fake-gh.ts';
import { FakeHttp } from '../../testing/fake-http.ts';
import { FakeSignIn } from '../../testing/fake-sign-in.ts';
import { postOf } from '../../testing/open-post-gate.ts';
import { programOverGh } from '../../testing/program-over-gh.ts';
import { CONNECTOR_OFF, connectorOffVariable } from '../connector-off.ts';
import type { ConnectorLoader, HostRuntime } from '../issue-hosts.ts';
import { RefusedError } from '../runtime.ts';
import { listedTracker } from './listed-tracker.ts';

/** A run over the fake `gh`, its environment `env`, a key saved for each test owner. */
function runtimeWith(env: Readonly<Record<string, string>> = {}, gh = new FakeGh()): HostRuntime {
  return { run: programOverGh(gh), http: new FakeHttp(), credentials: new FakeCredentials().savesTokensFor(TEST_OWNERS), signIn: new FakeSignIn(), env };
}

/** A loader no spec here may reach: an off or refused run builds no host. */
const noLoad: ConnectorLoader = () => Promise.reject(new Error('no host is built here'));

const LISTED = testConfig({ github: { repos: ['acme/web', 'globex/api'] } });

describe('listedTracker', () => {
  it('is off, building no host, when this machine turned the connector off', async () => {
    const variable = connectorOffVariable(GITHUB_REPOS_HOST);
    const end = await listedTracker(runtimeWith({ [variable]: CONNECTOR_OFF }), 'web', LISTED, 'read', undefined, noLoad);
    assert.deepEqual(end, { kind: 'off', line: `OFF ${variable}=${CONNECTOR_OFF} turns GitHub off on this machine; nothing was read or written` });
  });

  it('is off, building no host, when the team lists no repository, the purpose in its line', async () => {
    const end = await listedTracker(runtimeWith(), 'web', testConfig(), 'link', undefined, noLoad);
    assert.deepEqual(end, {
      kind: 'off',
      line: 'OFF no repository to link: list them as "owner/name" under github.repos in the team config; nothing was read or written',
    });
  });

  it('refuses a --repo the team does not list, building no host', async () => {
    await assert.rejects(listedTracker(runtimeWith(), 'web', LISTED, 'read', 'initech/app', noLoad), RefusedError);
  });

  it('builds the shipped tracker with every listed repository, or the one asked for', async () => {
    const every = await listedTracker(runtimeWith(), 'web', LISTED, 'read', undefined);
    assert.equal(every.kind, 'ready');
    assert.deepEqual(every.kind === 'ready' ? every.repos : [], ['acme/web', 'globex/api']);
    const one = await listedTracker(runtimeWith(), 'web', LISTED, 'read', ' Globex/API ');
    assert.deepEqual(one.kind === 'ready' ? [one.tracker.name, ...one.repos] : [], ['GitHub', 'globex/api']);
  });

  it("posts as its team, whose name the footer's hidden marker carries", async () => {
    const gh = new FakeGh();
    const listed = await listedTracker(runtimeWith({}, gh), 'web', LISTED, 'read', undefined);
    assert.equal(listed.kind, 'ready');
    if (listed.kind === 'ready') {
      await listed.tracker.comment({ repo: 'acme/web', number: 7 }, postOf('Thanks'));
    }
    assert.equal(sentBody(gh.ran.at(-1)), withStampFooter('Thanks', undefined, 'web'));
  });
});
