import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CliHarness, TEAM, USER_HOME } from '../testing/cli-harness.ts';
import { NO_PATHS_HOST } from '../testing/host.ts';
import { EXIT } from './runtime.ts';

const SETTINGS = join(USER_HOME, '.claude', 'settings.json');

/** The lead's AUTOMODE install rows of `check --all`, each cut to its flag word and file. */
async function installRows(kit: CliHarness, host?: typeof NO_PATHS_HOST): Promise<string[]> {
  const result = await kit.run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' }, ...(host === undefined ? {} : { host }) });
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.filter((line) => /AUTOMODE-(WIPED|MISSING|BLOCKED)/u.test(line));
}

async function installed(): Promise<CliHarness> {
  const kit = new CliHarness(TEAM);
  const result = await kit.run(['automode', 'install', '--yes']);
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return kit;
}

/** The settings file as it stands, read back as a record. */
function settingsOf(kit: CliHarness): Record<string, unknown> {
  const parsed: unknown = JSON.parse(kit.files.get(SETTINGS) ?? '{}');
  assert.ok(typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed));
  return { ...parsed };
}

describe('check AUTOMODE-WIPED, AUTOMODE-MISSING and AUTOMODE-BLOCKED (T6902)', () => {
  it('is quiet once automode install wrote the lines and the allow rules', async () => {
    assert.deepEqual(await installRows(await installed()), []);
  });

  it('flags a settings file rewritten whole after install, with the line to type (the regression of 12-10)', async () => {
    const kit = await installed();
    await kit.files.write(SETTINGS, JSON.stringify({ theme: 'dark' }));
    const rows = await installRows(kit);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', new RegExp(`AUTOMODE-WIPED ${SETTINGS.replace(/\\/gu, '\\\\')} no longer holds the \\d+ allow rule\\(s\\) teamrig wrote there nor team app's auto mode lines`, 'u'));
    assert.match(rows[0] ?? '', /Type `teamrig automode install --yes` to put them back/u);
  });

  it('flags a machine install never ran on as missing, not wiped', async () => {
    const rows = await installRows(new CliHarness(TEAM));
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /AUTOMODE-MISSING .* lacks team app's auto mode lines and \d+ of teamrig's allow rules/u);
  });

  it("flags an auto mode soft_deny and a deny rule on teamrig commands, naming each with its setting", async () => {
    const kit = await installed();
    const settings = settingsOf(kit);
    const autoMode = settings['autoMode'];
    assert.ok(typeof autoMode === 'object' && autoMode !== null);
    await kit.files.write(SETTINGS, JSON.stringify({ ...settings, autoMode: { ...autoMode, soft_deny: ['Never run teamrig queue'] }, permissions: { ...(typeof settings['permissions'] === 'object' ? settings['permissions'] : {}), deny: ['Bash(teamrig merge:*)'] } }));
    const rows = await installRows(kit);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /AUTOMODE-BLOCKED .* holds 2 rule\(s\) that stop or ask before teamrig commands \(permissions\.deny deny: Bash\(teamrig merge:\*\); autoMode\.soft_deny soft-deny: Never run teamrig queue\)/u);
  });

  it('says nothing on a host whose settings teamrig does not know', async () => {
    assert.deepEqual(await installRows(new CliHarness(TEAM), NO_PATHS_HOST), []);
  });
});
