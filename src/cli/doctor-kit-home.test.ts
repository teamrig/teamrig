import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cliLauncherFolder } from '../restore/cli-launcher.ts';
import { CliHarness, findingLines, KIT } from '../testing/cli-harness.ts';
import { FakeFolderPrivacy } from '../testing/fake-folder-privacy.ts';
import { FakeUserPath, quietRestore } from '../testing/fake-restore.ts';

/** The harness's team with its machine set up and teamrig on the PATH, so only the kit home check speaks. */
async function quietTeam(): Promise<CliHarness> {
  const kit = new CliHarness();
  await kit.holdSetUpMachine();
  return kit;
}

const restore = { ...quietRestore(), userPath: new FakeUserPath([cliLauncherFolder(KIT)]) };

describe('teamrig doctor: a kit home others can read (T7185, F2)', () => {
  it('judges the kit home and flags it open with the fix', async () => {
    const privacy = new FakeFolderPrivacy();
    privacy.verdicts.set(KIT, { kind: 'open', path: KIT, who: ['its group'], fix: [`chmod 700 '${KIT}'`] });
    const { stdout } = await (await quietTeam()).run(['doctor'], { restore, folderPrivacy: privacy });
    assert.deepEqual(findingLines(stdout), [
      'DOCTOR 1 finding(s), team app',
      `WARN kit-home-open ${KIT} can be read by more than your account (its group), and it holds the register, the inboxes and teamrig serve's token: run chmod 700 '${KIT}'`,
    ]);
    assert.deepEqual(privacy.judged, [KIT]);
  });

  it('stays clean for a kit home that is the user\'s alone', async () => {
    const { stdout } = await (await quietTeam()).run(['doctor'], { restore, folderPrivacy: new FakeFolderPrivacy() });
    assert.deepEqual(findingLines(stdout), ['DOCTOR clean, team app']);
  });
});
