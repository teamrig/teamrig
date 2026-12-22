import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { settingsWriteRefusal } from '../../core/settings-writers.ts';
import { kitAutoUpdateChosen, kitAutoUpdatePath, readKitAutoUpdate } from '../../kit/kit-auto-update.ts';
import { kitInstallLockPath } from '../../kit/kit-self-install.ts';
import { KIT_LOCK_BUSY } from '../../kit/kit-versions.ts';
import { CliHarness, KIT } from '../../testing/cli-harness.ts';
import { holdFileLock } from '../../testing/held-file-lock.ts';
import { RecordingMark } from '../../testing/recording-mark.ts';
import { EXIT } from '../runtime.ts';

describe('teamrig kit auto-update (T6180)', () => {
  let kit: CliHarness;

  beforeEach(() => {
    kit = new CliHarness();
  });

  it('follows the stable channel with no record, says so bare, and writes nothing (T7650)', async () => {
    const result = await kit.run(['kit', 'auto-update']);
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, ['auto-update on, the stable channel by default']]);
    assert.deepEqual(await readKitAutoUpdate(kit.files, KIT), { kind: 'on', channel: 'stable' });
    assert.equal(kit.files.get(kitAutoUpdatePath(KIT)), undefined);
  });

  it('shows the change and writes nothing without --yes', async () => {
    const result = await kit.run(['kit', 'auto-update', 'on', '--channel', 'preview']);
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, ['PREVIEW nothing written (add --yes to write): auto-update on, the stable channel by default -> on, the preview channel']]);
    assert.equal(kit.files.get(kitAutoUpdatePath(KIT)), undefined);
  });

  it('writes the default as a choice, so a later default never moves it, then reads it back', async () => {
    const result = await kit.run(['kit', 'auto-update', 'on', '--yes']);
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, ['WROTE auto-update on, the stable channel (was on, the stable channel by default)']]);
    assert.equal(await kitAutoUpdateChosen(kit.files, KIT), true);
    assert.deepEqual(await readKitAutoUpdate(kit.files, KIT), { kind: 'on', channel: 'stable' });
    const status = await kit.run(['kit', 'auto-update']);
    assert.deepEqual(status.stdout, ['auto-update on, the stable channel']);
  });

  it('moves between channels, says an unchanged choice, and turns off', async () => {
    await kit.run(['kit', 'auto-update', 'on', '--yes']);
    const moved = await kit.run(['kit', 'auto-update', 'on', '--channel', 'preview', '--yes']);
    assert.deepEqual(moved.stdout, ['WROTE auto-update on, the preview channel (was on, the stable channel)']);
    const same = await kit.run(['kit', 'auto-update', 'on', '--channel', 'preview', '--yes']);
    assert.deepEqual(same.stdout, ['UNCHANGED auto-update is on, the preview channel already']);
    const off = await kit.run(['kit', 'auto-update', 'off', '--yes']);
    assert.deepEqual(off.stdout, ['WROTE auto-update off (was on, the preview channel)']);
    assert.deepEqual(await readKitAutoUpdate(kit.files, KIT), { kind: 'off' });
  });

  it('tells a person who chose off apart from one who never chose', async () => {
    assert.equal(await kitAutoUpdateChosen(kit.files, KIT), false);
    await kit.run(['kit', 'auto-update', 'off', '--yes']);
    assert.deepEqual([await kitAutoUpdateChosen(kit.files, KIT), await readKitAutoUpdate(kit.files, KIT)], [true, { kind: 'off' }]);
  });

  it('reads a malformed record as off and says so, and on replaces it', async () => {
    await kit.files.write(kitAutoUpdatePath(KIT), '{"v":1,"on":true,"channel":"nightly"}\n');
    const status = await kit.run(['kit', 'auto-update']);
    assert.deepEqual(status.stdout, [`auto-update off (${kitAutoUpdatePath(KIT)} is malformed, so it reads as off)`]);
    const on = await kit.run(['kit', 'auto-update', 'on', '--yes']);
    assert.equal(on.code, EXIT.ok, on.stdout.join('\n'));
    assert.deepEqual(await readKitAutoUpdate(kit.files, KIT), { kind: 'on', channel: 'stable' });
  });

  it('refuses a word or a flag it does not take', async () => {
    for (const args of [['maybe'], ['on', 'off'], ['off', '--channel', 'preview'], ['--channel', 'stable'], ['on', '--channel', 'nightly'], ['--yes']]) {
      const result = await kit.run(['kit', 'auto-update', ...args]);
      assert.equal(result.code, EXIT.usage, args.join(' '));
    }
    assert.equal(kit.files.get(kitAutoUpdatePath(KIT)), undefined);
  });

  it('refuses its write where an agent runs it', async () => {
    const result = await kit.run(['kit', 'auto-update', 'on', '--yes'], { env: { CLAUDECODE: '1' } });
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED ${settingsWriteRefusal('kit auto-update', 'CLAUDECODE')}`]]);
    assert.equal(kit.files.get(kitAutoUpdatePath(KIT)), undefined);
  });

  it('refuses, writing nothing, while another process holds the install lock past the wait', async () => {
    await holdFileLock(kit, kitInstallLockPath(KIT));
    const result = await kit.run(['kit', 'auto-update', 'on', '--yes']);
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED teamrig kit auto-update: ${KIT_LOCK_BUSY}`]]);
    assert.equal(kit.files.get(kitAutoUpdatePath(KIT)), undefined);
  });

  it('lifts and sets the install mark around its write', async () => {
    const log: string[] = [];
    const result = await kit.run(['kit', 'auto-update', 'on', '--yes'], { installMark: new RecordingMark(log) });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(
      log.map((line) => [line.split(' ')[0], line.includes(kitAutoUpdatePath(KIT))]),
      [['lift', true], ['set', true]],
    );
  });
});
