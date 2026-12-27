import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { cliLauncherPath, cmdShimPath, KIT_LAUNCHER_FILE, shShimPath } from '../restore/cli-launcher.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { SEEDED_LAUNCHER_TEXT, seedKitHome, seedKitShims } from '../testing/kit-home.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { KitHomeClient } from './home-client.ts';
import { kitCurrentPath, kitCurrentRecordPath, kitVersionFolder } from './kit-versions.ts';

const HOME = 'C:/u/.teamrig';
const INSTALL = 'C:/u/.claude/plugins/cache/teamrig/teamrig/0.607.0';
const VERSION = '0.607.0';
const PLATFORMS = ['win32', 'linux'] as const;

/** A kit home as a session start of the hook's own install leaves it, beside that install. */
async function seeded(platform: NodeJS.Platform, version: string = VERSION): Promise<MemoryFiles> {
  const files = new MemoryFiles();
  await files.write(join(INSTALL, KIT_LAUNCHER_FILE), SEEDED_LAUNCHER_TEXT);
  await seedKitHome(files, HOME, version);
  await seedKitShims(files, HOME, platform);
  return files;
}

function clientOf(files: Files, platform: NodeJS.Platform): KitHomeClient {
  return new KitHomeClient({ files, kitHome: HOME, install: INSTALL, version: VERSION, platform });
}

describe('KitHomeClient', () => {
  it('names the version folder a shim runs while the kit home holds what the hook’s own install ships', async () => {
    for (const platform of PLATFORMS) {
      const client = clientOf(await seeded(platform), platform);
      assert.equal(await client.rootOf(shShimPath(HOME)), kitVersionFolder(HOME, VERSION), platform);
    }
    const windows = clientOf(await seeded('win32'), 'win32');
    assert.equal(await windows.rootOf(cmdShimPath(HOME)), kitVersionFolder(HOME, VERSION));
  });

  it('tells its shims by their path, in any case and either slash on Windows alone', () => {
    const windows = clientOf(new MemoryFiles(), 'win32');
    assert.equal(windows.shimOf('C:\\U\\.teamrig\\bin\\teamrig'), 'sh');
    assert.equal(windows.shimOf('C:/u/.teamrig/bin/TEAMRIG.CMD'), 'cmd');
    const linux = clientOf(new MemoryFiles(), 'linux');
    assert.equal(linux.shimOf(shShimPath(HOME)), 'sh');
    assert.equal(linux.shimOf('C:/u/.teamrig/bin/TEAMRIG'), undefined);
    assert.equal(linux.shimOf(cmdShimPath(HOME)), undefined, 'no cmd shim is written off Windows');
  });

  it('takes no other file: another folder, the launcher itself, a file of the version', async () => {
    const client = clientOf(await seeded('win32'), 'win32');
    for (const file of ['C:/u/bin/teamrig', cliLauncherPath(HOME), join(kitVersionFolder(HOME, VERSION), 'bin/teamrig')]) {
      assert.equal(client.shimOf(file), undefined, file);
      assert.equal(await client.rootOf(file), undefined, file);
    }
  });

  it('takes no shim while another version is current, or the two records do not name one', async () => {
    assert.equal(await clientOf(await seeded('win32', '0.606.0'), 'win32').rootOf(shShimPath(HOME)), undefined);
    for (const record of [kitCurrentPath(HOME), kitCurrentRecordPath(HOME)]) {
      const files = await seeded('win32');
      await files.remove(record);
      assert.equal(await clientOf(files, 'win32').rootOf(shShimPath(HOME)), undefined, record);
    }
  });

  it('takes no shim once any file it could run through is changed, missing or a link, whichever shim is placed', async () => {
    for (const platform of PLATFORMS) {
      const held = [shShimPath(HOME), cliLauncherPath(HOME), ...(platform === 'win32' ? [cmdShimPath(HOME)] : [])];
      for (const path of held) {
        const changed = await seeded(platform);
        await changed.write(path, `${changed.get(path) ?? ''}\n`);
        const missing = await seeded(platform);
        await missing.remove(path);
        const linked = await seeded(platform);
        linked.link(path, 'C:/w/teamrig');
        for (const [how, files] of [['changed', changed], ['missing', missing], ['linked', linked]] as const) {
          assert.equal(await clientOf(files, platform).rootOf(shShimPath(HOME)), undefined, `${platform} ${how} ${path}`);
        }
      }
    }
  });

  it('holds the launcher to the hook’s own install, so a launcher and a version copy changed alike are no match (C1)', async () => {
    const files = await seeded('win32');
    await files.write(cliLauncherPath(HOME), '// changed\n');
    await files.write(join(kitVersionFolder(HOME, VERSION), KIT_LAUNCHER_FILE), '// changed\n');
    assert.equal(await clientOf(files, 'win32').rootOf(shShimPath(HOME)), undefined);
    const bare = await seeded('win32');
    await bare.remove(join(INSTALL, KIT_LAUNCHER_FILE));
    assert.equal(await clientOf(bare, 'win32').rootOf(shShimPath(HOME)), undefined, 'an install with no launcher to compare');
  });

  it('takes no shim when a file it is held to cannot be read (C3)', async () => {
    for (const path of [kitCurrentPath(HOME), join(INSTALL, KIT_LAUNCHER_FILE), shShimPath(HOME), cmdShimPath(HOME), cliLauncherPath(HOME)]) {
      const files = new FaultyFiles(await seeded('win32')).fail('read', path, systemError('EACCES'));
      assert.equal(await clientOf(files, 'win32').rootOf(shShimPath(HOME)), undefined, path);
    }
  });

  it('reads no file for a path that is no shim (C2)', async () => {
    const files = await seeded('win32');
    let reads = 0;
    const counting = { read: (path: string) => ((reads += 1), files.read(path)), isPlainFile: (path: string) => ((reads += 1), files.isPlainFile(path)) };
    const client = new KitHomeClient({ files: counting, kitHome: HOME, install: INSTALL, version: VERSION, platform: 'win32' });
    assert.equal(await client.rootOf('C:/u/bin/teamrig'), undefined);
    assert.equal(reads, 0);
  });
});
