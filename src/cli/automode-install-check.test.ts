import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { APP, CLAUDE_SESSION, CliHarness, contextOf, TEAM, USER_HOME } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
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

describe('the session start and the auto mode install (T6902)', () => {
  const start = JSON.stringify({ cwd: APP, session_id: CLAUDE_SESSION, session_title: 'alpha', source: 'startup' });

  it('names a missing install in the start note', async () => {
    const text = contextOf(await new CliHarness(TEAM).run(['hook', 'session-start'], { stdin: start }));
    assert.match(text, /AUTOMODE-MISSING .* lacks /u);
  });

  it('still starts, with no auto mode note, when the settings cannot be read', async () => {
    const kit = new CliHarness(TEAM);
    const files = new FaultyFiles(kit.files).fail('read', SETTINGS, systemError('EACCES', 'EACCES: permission denied'));
    const result = await kit.run(['hook', 'session-start'], { stdin: start, files });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.doesNotMatch(contextOf(result), /AUTOMODE-/u);
  });
});

describe('the auto mode install check on files it cannot read (T6902)', () => {
  it('says nothing of a settings file that is no JSON, which doctor names as unreadable', async () => {
    const kit = await installed();
    await kit.files.write(SETTINGS, '{ not json');
    assert.deepEqual(await installRows(kit), []);
  });

  it('reads a damaged allow record as no rules teamrig wrote, so a rewritten file is missing, not wiped', async () => {
    const kit = await installed();
    const record = kit.files.paths().find((path) => path.endsWith('synced-allow-rules.json'));
    assert.ok(record !== undefined, kit.files.paths().join('\n'));
    await kit.files.write(record, 'not json');
    await kit.files.write(SETTINGS, JSON.stringify({ theme: 'dark' }));
    const rows = await installRows(kit);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /AUTOMODE-MISSING /u);
  });

  it('stops the check on any other failure to read the allow record, as it stops on the settings file, naming the error', async () => {
    const kit = await installed();
    const record = kit.files.paths().find((path) => path.endsWith('synced-allow-rules.json'));
    assert.ok(record !== undefined, kit.files.paths().join('\n'));
    const files = new FaultyFiles(kit.files).fail('read', record, systemError('EACCES', 'EACCES: permission denied'));
    const result = await kit.run(['check', '--all'], { env: { TEAMRIG_SESSION: 'lead' }, files });
    assert.notEqual(result.code, EXIT.ok);
    assert.match([...result.stdout, ...result.stderr].join('\n'), /EACCES/u);
  });
});
