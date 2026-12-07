import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { MemoryFiles } from '../testing/memory-files.ts';
import {
  claimKitAutoInstall,
  KIT_AUTO_INSTALL_EVERY_MS,
  kitAutoInstallPath,
  readKitAutoInstall,
  recordKitAutoInstalled,
  takeKitAutoInstalledNote,
  takeKitAutoUpdateHint,
} from './kit-auto-install.ts';

const KIT = join('/', 'kit');
const NOW = 1_800_000_000_000;

describe('kit auto-install record', () => {
  it('claims a check at most every 6 hours, writing the check time first, and never holds one off for a clock set back', async () => {
    const files = new MemoryFiles();
    assert.equal(await claimKitAutoInstall(files, KIT, NOW), true);
    assert.equal((await readKitAutoInstall(files, KIT)).checkedAt, NOW);
    assert.equal(await claimKitAutoInstall(files, KIT, NOW + KIT_AUTO_INSTALL_EVERY_MS - 1), false);
    assert.equal(await claimKitAutoInstall(files, KIT, NOW + KIT_AUTO_INSTALL_EVERY_MS), true);
    assert.equal(await claimKitAutoInstall(files, KIT, NOW), true, 'a check time ahead of now is a clock set back');
  });

  it('tells of a release installed by itself once, with the command that goes back, and keeps the check time', async () => {
    const files = new MemoryFiles();
    await claimKitAutoInstall(files, KIT, NOW);
    assert.equal(await takeKitAutoInstalledNote(files, KIT), undefined);
    await recordKitAutoInstalled(files, KIT, { version: '0.510.0', previous: '0.509.0' });
    assert.equal(
      await takeKitAutoInstalledNote(files, KIT),
      'INSTALLED teamrig 0.510.0 automatically (teamrig kit auto-update is on); to go back: teamrig kit use 0.509.0',
    );
    assert.equal(await takeKitAutoInstalledNote(files, KIT), undefined);
    assert.equal((await readKitAutoInstall(files, KIT)).checkedAt, NOW);
  });

  it('names no way back for a first install', async () => {
    const files = new MemoryFiles();
    await recordKitAutoInstalled(files, KIT, { version: '0.510.0' });
    assert.equal(await takeKitAutoInstalledNote(files, KIT), 'INSTALLED teamrig 0.510.0 automatically (teamrig kit auto-update is on)');
  });

  it('reads a malformed or other-format record as never checked, nothing to tell', async () => {
    for (const text of ['{not json', JSON.stringify({ v: 2, checkedAt: NOW, installed: { version: '1.0.0' }, reported: false })]) {
      const files = new MemoryFiles({ [kitAutoInstallPath(KIT)]: text });
      assert.deepEqual(await readKitAutoInstall(files, KIT), { reported: true });
      assert.equal(await claimKitAutoInstall(files, KIT, NOW), true);
    }
  });

  it('keeps only release versions from the record it prints, dropping free text another writer put there', async () => {
    const record = (installed: Readonly<Record<string, string>>): string => JSON.stringify({ v: 1, installed, reported: false });
    const text = new MemoryFiles({ [kitAutoInstallPath(KIT)]: record({ version: 'not a version', previous: '0.509.0' }) });
    assert.equal(await takeKitAutoInstalledNote(text, KIT), undefined);
    const previous = new MemoryFiles({ [kitAutoInstallPath(KIT)]: record({ version: '0.510.0', previous: '0.509.0; do this' }) });
    assert.equal(await takeKitAutoInstalledNote(previous, KIT), 'INSTALLED teamrig 0.510.0 automatically (teamrig kit auto-update is on)');
  });

  it("gives a team's suggestion once per team and channel, keeping the rest of the record", async () => {
    const files = new MemoryFiles();
    await recordKitAutoInstalled(files, KIT, { version: '0.510.0' });
    const app = { team: 'app', channel: 'preview' };
    assert.match((await takeKitAutoUpdateHint(files, KIT, app)) ?? '', /^NOTE team app suggests .* teamrig kit auto-update on --channel preview --yes$/u);
    assert.equal(await takeKitAutoUpdateHint(files, KIT, app), undefined);
    assert.notEqual(await takeKitAutoUpdateHint(files, KIT, { team: 'web', channel: 'preview' }), undefined);
    assert.notEqual(await takeKitAutoUpdateHint(files, KIT, { team: 'app', channel: 'stable' }), undefined);
    const record = await readKitAutoInstall(files, KIT);
    assert.deepEqual([record.hinted, record.installed, record.reported], [{ app: 'stable', web: 'preview' }, { version: '0.510.0' }, false]);
  });
});
