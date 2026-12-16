import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { installLauncherKit, LAUNCHER_KIT_LAUNCHER } from '../testing/launcher-kit.ts';
import { MemoryLauncherFiles } from '../testing/memory-launcher-files.ts';
import { RecordingMark } from '../testing/recording-mark.ts';
import { markedMutex, type InstallMark } from './install-mark.ts';
import { checkInstall, parseVerified, textHash, VERIFIED_NAME } from './launcher.ts';
import { kitInstallMutex, seededMutex, seedSpeedCache } from './speed-cache-seed.ts';

const KIT = join('/home/me/.teamrig');
const VERSION = '1.2.3';
const FOLDER = join(KIT, 'versions', VERSION);
const MAIN = 'dist/cli/main.js';
const LAUNCHER = LAUNCHER_KIT_LAUNCHER;

/** An intact install named current, with the kit launcher in bin/ unless `launcher` is false. */
function installed<F extends MemoryLauncherFiles>(files: F, launcher = true): F {
  return installLauncherKit(files, KIT, VERSION, launcher);
}

/** Memory files under the install mark: a write is refused while the mark is set, as the deny entry or mode refuses it. */
class MarkedFiles extends MemoryLauncherFiles implements InstallMark {
  marked = true;

  async lift(): Promise<void> {
    this.marked = false;
  }

  async set(): Promise<void> {
    this.marked = true;
  }

  override async replace(path: string, text: string): Promise<void> {
    if (this.marked) throw new Error(`EPERM ${path}`);
    await super.replace(path, text);
  }
}

describe('seedSpeedCache (T7214)', () => {
  it('writes the cache for the kit launcher, so its next check hashes no listed file', async () => {
    const files = installed(new MemoryLauncherFiles());
    await seedSpeedCache(files, KIT);
    assert.equal(parseVerified(files.text(join(FOLDER, VERIFIED_NAME)))?.launcherHash, textHash(LAUNCHER));
    files.reads.length = 0;
    assert.equal((await checkInstall(files, KIT, MAIN, textHash(LAUNCHER))).kind, 'intact');
    assert.ok(!files.reads.includes(join(FOLDER, MAIN)), 'a seeded file is not hashed again');
  });

  it('writes nothing with no kit launcher, or no intact current', async () => {
    const noLauncher = installed(new MemoryLauncherFiles(), false);
    const broken = installed(new MemoryLauncherFiles());
    broken.put(join(FOLDER, MAIN), 'changed');
    for (const files of [noLauncher, broken]) {
      await seedSpeedCache(files, KIT);
      assert.equal(files.text(join(FOLDER, VERIFIED_NAME)), undefined);
    }
  });
});

describe('seededMutex', () => {
  it('seeds after the task, while the mark it wraps is still lifted', async () => {
    const log: string[] = [];
    const marked = markedMutex(new InlineMutex(), new RecordingMark(log), [{ path: 'a', tree: true }], () => undefined);
    const seeded = seededMutex(
      marked,
      async () => {
        log.push('seed');
      },
      () => undefined,
    );
    assert.equal(
      await seeded.run(async () => {
        log.push('task');
        return 'done';
      }),
      'done',
    );
    assert.deepEqual(
      log.map((line) => line.split(' ')[0]),
      ['lift', 'task', 'seed', 'set'],
    );
  });

  it('seeds nothing after a task that throws', async () => {
    const seeds: string[] = [];
    const run = seededMutex(new InlineMutex(), async () => { seeds.push('seed'); }, () => undefined).run(async () => {
      throw new Error('task failed');
    });
    await assert.rejects(run, /task failed/);
    assert.deepEqual(seeds, []);
  });

  it('reports a seed that fails and still gives the task its result', async () => {
    const reported: unknown[] = [];
    const seeded = seededMutex(new InlineMutex(), async () => { throw new Error('seed failed'); }, (error) => { reported.push(error); });
    assert.equal(await seeded.run(async () => 'done'), 'done');
    assert.match(String(reported[0]), /seed failed/);
  });
});

describe('kitInstallMutex', () => {
  it('writes the speed cache the mark refuses the launcher, and sets the mark again after (T7214)', async () => {
    const files = installed(new MarkedFiles());
    assert.equal((await checkInstall(files, KIT, MAIN, textHash(LAUNCHER))).kind, 'intact');
    assert.equal(files.text(join(FOLDER, VERIFIED_NAME)), undefined, 'the marked install refuses the launcher its cache');
    await kitInstallMutex(new InlineMutex(), files, files, KIT, () => undefined).run(async () => undefined);
    assert.ok(parseVerified(files.text(join(FOLDER, VERIFIED_NAME))));
    assert.equal(files.marked, true);
  });
});
