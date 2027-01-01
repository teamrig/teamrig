import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { HostSource } from '../composition/host-ports.ts';
import { cliLauncherFolder } from '../restore/cli-launcher.ts';
import { bareHost } from '../testing/bare-host.ts';
import { CliHarness, findingLines, KIT, USER_HOME } from '../testing/cli-harness.ts';
import { FakeFolderPrivacy } from '../testing/fake-folder-privacy.ts';
import { FakeHooks } from '../testing/fake-hooks.ts';
import { FakeUserPath, quietRestore } from '../testing/fake-restore.ts';
import { SHIPPED_HOST, UNKNOWN_PLACES_HOST } from '../testing/host.ts';
import type { UnreadReason } from '../update/unread.ts';

const CHECK_FILE = join(KIT, 'updates', 'check.json');
const CHECKED_AT = Date.parse('2030-01-20T08:30:00Z');
const restore = { ...quietRestore(), userPath: new FakeUserPath([cliLauncherFolder(KIT)]) };

/** A set up machine with teamrig 0.332.0 installed from marketplace `kit`, whose last update check kept `unread`. */
async function checked(unread: Readonly<Record<string, UnreadReason>>): Promise<CliHarness> {
  const kit = new CliHarness();
  await kit.holdSetUpMachine();
  const plugins = { 'teamrig@kit': [{ scope: 'user', installPath: '/cache/teamrig/0.332.0', version: '0.332.0' }] };
  await kit.files.write(join(USER_HOME, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
  await kit.files.write(CHECK_FILE, JSON.stringify({ checkedAt: CHECKED_AT, published: {}, unread: { kit: unread }, dismissed: {} }));
  return kit;
}

/** Doctor's lines on an unread version, whatever else it finds on the host. */
async function unreadLines(kit: CliHarness, hooks: FakeHooks, host: HostSource = SHIPPED_HOST): Promise<string[]> {
  const { stdout } = await kit.run(['doctor'], { restore, folderPrivacy: new FakeFolderPrivacy(), hooks, host });
  return findingLines(stdout).filter((line) => line.startsWith('WARN update-unread'));
}

describe('teamrig doctor: an update check that read no version (T5376)', () => {
  it('tells it with the reason from the kept answer, asking no network and writing nothing', async () => {
    const kit = await checked({ teamrig: 'not-asked' });
    const kept = await kit.files.read(CHECK_FILE);
    const hooks = new FakeHooks();
    const [line, ...others] = await unreadLines(kit, hooks);
    assert.match(line ?? '', /^WARN update-unread teamrig 0\.332\.0 \(marketplace kit\): .* git got no answer from its repository/);
    assert.deepEqual(others, []);
    assert.deepEqual(hooks.ran.filter((request) => request.argv.includes('ls-remote') || request.argv.includes('fetch')), []);
    assert.equal(await kit.files.read(CHECK_FILE), kept);
  });

  it('is quiet once the version was read, and for a plugin no longer installed', async () => {
    assert.deepEqual(await unreadLines(await checked({}), new FakeHooks()), []);
    assert.deepEqual(await unreadLines(await checked({ 'teamrig-pane': 'not-asked' }), new FakeHooks()), []);
  });

  it('is quiet on a host with no plugin store, or whose plugins folder teamrig does not know', async () => {
    const kit = await checked({ teamrig: 'not-asked' });
    assert.deepEqual(await unreadLines(kit, new FakeHooks(), bareHost), []);
    assert.deepEqual(await unreadLines(kit, new FakeHooks(), UNKNOWN_PLACES_HOST), []);
  });
});
