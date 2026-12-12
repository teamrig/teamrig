import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { KIT_VERSION } from '../core/version.ts';
import { cliLauncherFolder } from '../restore/cli-launcher.ts';
import { launcherRecordPath, LAUNCHER_RECORD_FORMAT } from '../restore/launcher-refresh.ts';
import { CliHarness, findingLines, KIT, TEAM } from '../testing/cli-harness.ts';
import { FakeLogonEntry, FakeUserPath, quietRestore } from '../testing/fake-restore.ts';

const ON_PATH = new FakeUserPath([cliLauncherFolder(KIT)]);

/** The harness's team, its secret deny lines held and teamrig on the PATH, so only the restore check speaks. */
async function team(): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  await kit.holdSecretDeny();
  return kit;
}

async function doctorLines(kit: CliHarness, logon: FakeLogonEntry | undefined): Promise<readonly string[]> {
  return findingLines((await kit.run(['doctor'], { restore: { ...quietRestore(), userPath: ON_PATH, logon } })).stdout);
}

describe('teamrig doctor: the restore logon entry (T6908)', () => {
  it('flags a machine with no logon entry and no restore uninstall, as one a team was moved to, reading the entry live', async () => {
    const logon = new FakeLogonEntry();
    assert.deepEqual(await doctorLines(await team(), logon), [
      'DOCTOR 1 finding(s), team app',
      `WARN restore-missing no logon entry at ${logon.where} starts the restore, so a restart of this machine brings no session back: ` +
        'run teamrig restore install --yes, or teamrig restore uninstall --yes where nothing should restore at logon',
    ]);
    assert.equal(logon.command, undefined);
  });

  it('stays clean when the entry is there', async () => {
    assert.deepEqual(await doctorLines(await team(), new FakeLogonEntry('"conhost.exe" --headless "node" "check.js"')), ['DOCTOR clean, team app']);
  });

  it('stays clean when restore uninstall took the entry out', async () => {
    const kit = await team();
    const record = { v: LAUNCHER_RECORD_FORMAT, version: KIT_VERSION, at: '2030-01-08T09:00:00.000Z', registered: [], found: [], uninstalled: true };
    await kit.files.write(launcherRecordPath(KIT), `${JSON.stringify(record, null, 2)}\n`);
    assert.deepEqual(await doctorLines(kit, new FakeLogonEntry()), ['DOCTOR clean, team app']);
  });

  it('stays clean on a system where teamrig sets no logon entry', async () => {
    assert.deepEqual(await doctorLines(await team(), undefined), ['DOCTOR clean, team app']);
  });
});
