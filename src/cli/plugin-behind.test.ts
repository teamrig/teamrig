import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { HostSource } from '../composition/host-ports.ts';
import { KIT_NAME } from '../core/home.ts';
import { KIT_VERSION } from '../core/version.ts';
import { isUnsupported, type HostPlugin, type PluginInstall } from '../ports/host/index.ts';
import { bareHost } from '../testing/bare-host.ts';
import { CliHarness, TEAM, USER_HOME } from '../testing/cli-harness.ts';
import { SHIPPED_HOST, testPaths, UNKNOWN_PLACES_HOST } from '../testing/host.ts';
import { newerPublished } from './plugin-behind.ts';

const SEEN = { env: {}, platform: 'linux' } as const;
const INSTALL: PluginInstall = { key: 'teamrig@kit', plugin: KIT_NAME, marketplace: 'kit', reach: { kind: 'every project' }, installPath: '/p/teamrig', version: '0.505.0', revision: '' };

function shippedPlugin(): HostPlugin {
  const { plugin } = SHIPPED_HOST(SEEN);
  assert.ok(!isUnsupported(plugin), 'the shipped host installs no plugin');
  return plugin;
}

/** What `source`'s marketplace is read to publish, on a machine whose marketplace folder holds the kit's version. */
async function published(source: HostSource): Promise<string | undefined> {
  const plugin = shippedPlugin();
  const kit = new CliHarness(TEAM);
  const folder = testPaths().pluginsFolder(USER_HOME);
  assert.ok(folder !== undefined, 'the shipped host names no plugins folder');
  await kit.files.write(join(folder, plugin.listFile), JSON.stringify({ version: 2, plugins: { [INSTALL.key]: [{ scope: 'user', installPath: INSTALL.installPath, version: INSTALL.version }] } }));
  await kit.files.write(join(folder, plugin.marketplacesFile), JSON.stringify({ kit: { source: { source: 'directory', path: '/market' }, installLocation: '/market' } }));
  await kit.files.write(join('/market', '.claude-plugin/marketplace.json'), JSON.stringify({ name: 'kit', plugins: [{ name: KIT_NAME, source: './plugins/teamrig' }] }));
  await kit.files.write(join('/market', 'plugins/teamrig/.claude-plugin/plugin.json'), JSON.stringify({ name: KIT_NAME, version: KIT_VERSION }));
  return newerPublished(kit.runtime(), source(SEEN), plugin, INSTALL);
}

describe('newerPublished (T7975)', () => {
  it('names the newer version the marketplace publishes', async () => {
    assert.equal(await published(SHIPPED_HOST), KIT_VERSION);
  });

  it('is undefined on a host that names no plugins folder', async () => {
    assert.equal(await published(UNKNOWN_PLACES_HOST), undefined);
  });

  it('is undefined on a host that tells none of its folders', async () => {
    assert.equal(await published(() => bareHost()), undefined);
  });
});
