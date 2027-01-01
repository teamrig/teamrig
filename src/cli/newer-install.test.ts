import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { kitCurrentPath } from '../kit/kit-versions.ts';
import { bareHost } from '../testing/bare-host.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { SHIPPED_HOST } from '../testing/host.ts';
import { seedKitHome } from '../testing/kit-home.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { stepsIfKnown } from './host.ts';
import { newerInstallNote } from './newer-install.ts';

const HOME = join('/', 'u');
const KIT_HOME = join(HOME, '.teamrig');
const LIST = join(HOME, '.claude', 'plugins', 'installed_plugins.json');
const PROJECT = join('/', 'work', 'app');
const RUNNING = '0.505.0';
const RELOAD = stepsIfKnown({ host: SHIPPED_HOST, env: {}, platform: 'linux' })?.reloadPlugins ?? '';

/** A plugin install of `version` for every project, or for `project` alone. */
function install(version: string, project?: string): JsonRecord {
  const path = join(HOME, '.claude', 'plugins', 'cache', 'teamrig', 'teamrig', version);
  return project === undefined ? { scope: 'user', installPath: path, version } : { scope: 'project', projectPath: project, installPath: path, version };
}

function listOf(plugins: Readonly<Record<string, readonly JsonRecord[]>>): string {
  return JSON.stringify({ version: 2, plugins });
}

function noteOf(files: MemoryFiles, host = SHIPPED_HOST): Promise<string | undefined> {
  return newerInstallNote({ files, env: {}, userHome: HOME, cwd: PROJECT, host, platform: 'linux' }, RUNNING);
}

describe('newerInstallNote', () => {
  it('names the newest teamrig the plugin list installs here and the step that loads it, no install path', async () => {
    const files = new MemoryFiles();
    await files.write(LIST, listOf({ 'teamrig@teamrig': [install('0.507.0')], 'teamrig-pane@teamrig': [install('0.900.0')] }));
    const note = await noteOf(files);
    assert.equal(note, `NOTE teamrig 0.507.0 is installed, but this tab still runs 0.505.0, which may lack the command: ${RELOAD} loads 0.507.0.`);
    assert.notEqual(RELOAD, '');
    assert.doesNotMatch(note ?? '', /cache|\.teamrig/);
  });

  it("names the kit's current version when it is the newest, and the newer of the two otherwise", async () => {
    const files = new MemoryFiles();
    await seedKitHome(files, KIT_HOME, '0.508.0');
    assert.match((await noteOf(files)) ?? '', /^NOTE teamrig 0\.508\.0 is installed/);
    await files.write(LIST, listOf({ 'teamrig@teamrig': [install('0.509.0')] }));
    assert.match((await noteOf(files)) ?? '', /^NOTE teamrig 0\.509\.0 is installed/);
  });

  it('says nothing when no install is newer, or the newer one is for another project or another plugin', async () => {
    const files = new MemoryFiles();
    assert.equal(await noteOf(files), undefined);
    await seedKitHome(files, KIT_HOME, RUNNING);
    await files.write(LIST, listOf({ 'teamrig@teamrig': [install('0.504.0'), install('0.600.0', join('/', 'work', 'other'))], 'teamrig-pane@teamrig': [install('0.700.0')] }));
    assert.equal(await noteOf(files), undefined);
    await files.write(LIST, listOf({ 'teamrig@teamrig': [install('0.600.0', PROJECT)] }));
    assert.match((await noteOf(files)) ?? '', /^NOTE teamrig 0\.600\.0 is installed/);
  });

  it('reads only the kit on a host that keeps no plugin list, and names a new session for the step', async () => {
    const files = new MemoryFiles();
    await files.write(LIST, listOf({ 'teamrig@teamrig': [install('0.507.0')] }));
    assert.equal(await noteOf(files, () => bareHost()), undefined);
    await seedKitHome(files, KIT_HOME, '0.506.0');
    assert.equal(await noteOf(files, () => bareHost()), 'NOTE teamrig 0.506.0 is installed, but this tab still runs 0.505.0, which may lack the command: a new session loads 0.506.0.');
  });

  it('says nothing when the installs cannot be read, so the usage error still prints alone', async () => {
    const files = new MemoryFiles();
    await files.write(LIST, listOf({ 'teamrig@teamrig': [install('0.507.0')] }));
    const unreadable = new FaultyFiles(files).fail('read', kitCurrentPath(KIT_HOME), systemError('EACCES'));
    assert.equal(await newerInstallNote({ files: unreadable, env: {}, userHome: HOME, cwd: PROJECT, host: SHIPPED_HOST, platform: 'linux' }, RUNNING), undefined);
  });
});
