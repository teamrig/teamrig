import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { API_VERSION, apiVersionNotice, connectorAdapterProblems, connectorDeclarationProblems, featuresOf, type ProgramRequest, type ProgramRunner } from '../../../plugin-api/index.ts';
import { connectorDeps, portsOf } from '../../../testing/adapter-deps.ts';
import { FakeCredentials, ownerToken } from '../../../testing/fake-credentials.ts';
import { declaration } from './declaration.ts';
import adapter from './index.ts';

describe('the GitHub adapter', () => {
  it('declares a tracker and a code host built for the plugin API of this teamrig', () => {
    assert.deepEqual(connectorDeclarationProblems(declaration), []);
    assert.equal(declaration.id, 'github');
    assert.equal(declaration.name, 'GitHub');
    assert.deepEqual(declaration.kinds, ['tracker', 'codehost']);
    assert.equal(declaration.refPrefix, 'gh:');
    assert.equal(apiVersionNotice(declaration.apiVersion, API_VERSION), undefined);
  });

  it('supports every tracker and code host feature but the hidden mark, which GitHub has none of', () => {
    const others = featuresOf('connector').filter((row) => row.id !== 'tracker.hidden-mark' && row.group !== 'chat');
    for (const row of others) {
      assert.equal(declaration.manifest[row.id].kind, 'supported', row.id);
    }
    assert.deepEqual(declaration.manifest['tracker.hidden-mark'], {
      kind: 'unsupported',
      notice: 'GitHub shows every mark on an issue to its readers: a mark there is a label or a comment',
    });
  });

  it('enters through defineConnector with that declaration', () => {
    assert.equal(adapter.declaration, declaration);
    assert.deepEqual(connectorAdapterProblems(adapter), []);
  });

  it('builds one host that is both the tracker and the code host, so the two share one pick of a repository key', async () => {
    const credentials = new FakeCredentials().savesTokensFor(['acme']);
    const ports = portsOf(adapter, connectorDeps({ credentials }));
    assert.equal(ports.tracker, ports.codeHost);
    assert.equal(ports.tracker.name, 'GitHub');
    assert.equal((await ports.tracker.reach('acme/web', 'read')).kind, 'reached');
    assert.equal((await ports.codeHost.reach('acme/web', 'read')).kind, 'reached');
    assert.deepEqual(credentials.reads, ['teamrig-gh-acme.web', 'teamrig-gh-acme']);
  });

  it('names its items and its repositories by gh: refs and addresses (T7831)', () => {
    const ports = portsOf(adapter);
    assert.deepEqual(Object.keys(ports), ['tracker', 'codeHost', 'refs', 'places']);
    assert.equal(ports.refs.refOf({ repo: 'acme/web', number: 7 }), 'gh:acme/web#7');
    assert.equal(ports.places.addressOf('acme/web'), 'gh:acme/web');
  });

  it('reaches GitHub only through the program runner it is handed, as gh with the key of the repository owner, told not to prompt', async () => {
    const asked: ProgramRequest[] = [];
    const run: ProgramRunner = (request) => {
      asked.push(request);
      return Promise.resolve({ end: { kind: 'exited', code: 0 }, stdout: JSON.stringify({ login: 'octo' }), stderr: '' });
    };
    const ports = portsOf(adapter, connectorDeps({ run, env: { HOME: '/own' }, credentials: new FakeCredentials().savesTokensFor(['acme']) }));
    assert.deepEqual(await ports.tracker.viewer('acme/web'), { kind: 'found', login: 'octo' });
    assert.deepEqual(
      asked.map((request) => [request.program, request.env]),
      [['gh', { HOME: '/own', GH_TOKEN: ownerToken('acme'), GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }]],
    );
  });

  it('reaches nothing for an owner with no saved key', async () => {
    const ports = portsOf(adapter);
    assert.equal((await ports.tracker.reach('acme/web', 'read')).kind, 'unreachable');
  });

  it('takes no key of a config section yet, and says so of one it is handed', () => {
    assert.deepEqual(declaration.configKeys, {});
    const problems: string[] = [];
    adapter.configure({ repos: ['acme/web'] }, (key, problem) => problems.push(`${key} ${problem}`));
    assert.deepEqual(problems, ['repos is no key of the GitHub connector; it takes none']);
  });
});
