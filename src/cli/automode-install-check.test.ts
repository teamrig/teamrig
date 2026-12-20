import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, posix } from 'node:path';
import { hostPaths as antigravityPaths } from '../adapters/hosts/antigravity-cli/paths.ts';
import { antigravityPermissions } from '../adapters/hosts/antigravity-cli/permissions.ts';
import { formatConfig } from '../config/load.ts';
import { APP, CLAUDE_SESSION, CliHarness, contextOf, TEAM, USER_HOME } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { isUnsupported, type HostBlockRule, type HostRulesPlace, type PermissionsAnswer } from '../ports/host/index.ts';
import { LEGACY_PERMISSION_HOST, LEGACY_PERMISSION_SETTINGS, NO_PATHS_HOST, SHIPPED_HOST } from '../testing/host.ts';
import { autoModeInstallTexts, INSTALL_LINE } from './automode-install-check.ts';
import { EXIT } from './runtime.ts';

const SETTINGS = join(USER_HOME, '.claude', 'settings.json');
const LEGACY_SETTINGS = LEGACY_PERMISSION_SETTINGS(USER_HOME);

/** The lead's AUTOMODE install rows of `check --all`, each cut to its flag word and file. */
async function installRows(kit: CliHarness, host?: HostSource, extra?: { readonly platform?: NodeJS.Platform; readonly env?: Record<string, string> }): Promise<string[]> {
  const result = await kit.run(['check', '--all'], {
    env: { TEAMRIG_SESSION: 'lead', ...(extra?.env ?? {}) },
    ...(host === undefined ? {} : { host }),
    ...(extra?.platform === undefined ? {} : { platform: extra.platform }),
  });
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
    assert.match(rows[0] ?? '', /AUTOMODE-BLOCKED 2 rule\(s\) stop or ask before teamrig commands \(permissions\.deny deny: Bash\(teamrig merge:\*\) in \S+settings\.json; autoMode\.soft_deny soft-deny: Never run teamrig queue in \S+settings\.json\)/u);
  });

  it('says nothing on a host whose settings teamrig does not know', async () => {
    assert.deepEqual(await installRows(new CliHarness(TEAM), NO_PATHS_HOST), []);
  });

  it('reads block rules from project, local and managed settings layers, naming each with its file', async () => {
    const kit = await installed();
    const projectShared = join(APP, '.claude', 'settings.json');
    const projectLocal = join(APP, '.claude', 'settings.local.json');
    const managedFile = '/etc/claude-code/managed-settings.json';
    const managedDropIn = '/etc/claude-code/managed-settings.d/10-policy.json';
    const managedHidden = '/etc/claude-code/managed-settings.d/.hidden.json';
    await kit.files.write(projectShared, JSON.stringify({ permissions: { deny: ['Bash(teamrig merge:*)'] } }));
    await kit.files.write(projectLocal, JSON.stringify({ permissions: { ask: ['PowerShell(teamrig queue *)'] } }));
    await kit.files.write(managedFile, JSON.stringify({ autoMode: { soft_deny: ['Never run teamrig deploy'] } }));
    await kit.files.write(managedDropIn, JSON.stringify({ permissions: { deny: ['Bash(teamrig pr *)'] } }));
    await kit.files.write(managedHidden, JSON.stringify({ permissions: { deny: ['Bash(teamrig list *)'] } }));

    const rows = await installRows(kit, undefined, { platform: 'linux' });
    assert.equal(rows.length, 1, rows.join('\n'));
    const expected =
      `AUTOMODE-BLOCKED 4 rule(s) stop or ask before teamrig commands (` +
      `permissions.deny deny: Bash(teamrig merge:*) in ${projectShared}; ` +
      `permissions.ask ask: PowerShell(teamrig queue *) in ${projectLocal}; ` +
      `autoMode.soft_deny soft-deny: Never run teamrig deploy in ${managedFile}; ` +
      `permissions.deny deny: Bash(teamrig pr *) in ${managedDropIn}): remove them in the AI CLI's settings; teamrig never edits them.`;
    assert.ok(rows[0]?.includes(expected), rows.join('\n'));
  });

  it('skips an unreadable project or managed layer file and still reports block rules from the other layers', async () => {
    const kit = await installed();
    const projectShared = join(APP, '.claude', 'settings.json');
    const projectLocal = join(APP, '.claude', 'settings.local.json');
    await kit.files.write(projectShared, '{ not json');
    await kit.files.write(projectLocal, JSON.stringify({ permissions: { deny: ['Bash(teamrig queue:*)'] } }));

    const rows = await installRows(kit, undefined, { platform: 'linux' });
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.ok(rows[0]?.includes(`AUTOMODE-BLOCKED 1 rule(s) stop or ask before teamrig commands (permissions.deny deny: Bash(teamrig queue:*) in ${projectLocal})`), rows.join('\n'));
  });

  it('names each allow rule the host leaves out and why, with the install line to type', () => {
    const texts = autoModeInstallTexts(
      {
        path: SETTINGS,
        state: { kind: 'installed' },
        blocks: [],
        leftOut: [{ rule: 'bash(teamrig list *)', reason: 'the earlier permission key "*" denies "*"' }],
      },
      'app',
    );
    assert.equal(texts.length, 1);
    assert.match(texts[0] ?? '', /^AUTOMODE-LEFT-OUT .*bash\(teamrig list \*\) \(the earlier permission key "\*" denies "\*"\)/u);
    assert.ok(texts[0]?.includes(INSTALL_LINE));
  });

  it("prints AUTOMODE-LEFT-OUT through doctor when the writer leaves an allow out after a person's earlier wildcard deny", async () => {
    const kit = new CliHarness(TEAM);
    await kit.files.write(LEGACY_SETTINGS, formatConfig({ permission: { '*': 'deny', bash: { ls: 'allow' } } }));
    const result = await kit.run(['doctor'], { host: LEGACY_PERMISSION_HOST, platform: 'linux' });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const line = result.stdout.find((one) => one.includes('AUTOMODE-LEFT-OUT'));
    assert.ok(line !== undefined, result.stdout.join('\n'));
    assert.match(line, /^WARN automode-install AUTOMODE-LEFT-OUT .*bash\(teamrig list \*\) \(the earlier permission key "\*" denies "\*" \(the last matching rule wins/u);
    assert.ok(line.includes('teamrig automode install --yes'));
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

const USER_RULES = join(USER_HOME, 'block.rules');
const PROJECT_RULES = join(APP, 'block.rules');

/** A rules file's block lines as the fake host words them: `stop <program> ...` denies, `ask <program> ...` asks. */
function fakeBlocks(text: string, program: string): PermissionsAnswer<readonly HostBlockRule[]> {
  if (text.startsWith('garbage')) {
    return { ok: false, problem: 'is no rules file' };
  }
  return {
    ok: true,
    value: text.split('\n').flatMap((line): HostBlockRule[] => {
      const [verb, first] = line.split(' ');
      return first === program && (verb === 'stop' || verb === 'ask') ? [{ setting: 'rule', rule: line, effect: verb === 'stop' ? 'deny' : 'ask' }] : [];
    }),
  };
}

/**
 * The shipped host whose block rules sit in every rules file, as Codex CLI's do: the person's own file and the
 * project's, each read through `denyRules.blockRules`; every other port the shipped one.
 */
const PER_FILE_BLOCKS_HOST: HostSource = (given) => {
  const ports = SHIPPED_HOST(given);
  const { permissions } = ports;
  if (isUnsupported(permissions)) {
    return ports;
  }
  const places = (_home: string, project: string): readonly HostRulesPlace[] => [
    { kind: 'file', path: USER_RULES, loads: 'always' },
    { kind: 'file', path: join(project, 'block.rules'), loads: 'trusted-project' },
  ];
  return { ...ports, permissions: { ...permissions, denyRules: { ...permissions.denyRules, places, blockRules: fakeBlocks } } };
};

describe('the auto mode install check on a host whose block rules sit in every rules file (T6903)', () => {
  it("names each rule in any file a session reads with its file, and leaves the rules document's own unread", async () => {
    const kit = await installed();
    const settings = settingsOf(kit);
    await kit.files.write(SETTINGS, JSON.stringify({ ...settings, permissions: { ...(typeof settings['permissions'] === 'object' ? settings['permissions'] : {}), deny: ['Bash(teamrig merge:*)'] } }));
    await kit.files.write(USER_RULES, 'stop teamrig merge\nstop other queue');
    await kit.files.write(PROJECT_RULES, 'ask teamrig queue');
    const rows = await installRows(kit, PER_FILE_BLOCKS_HOST);
    assert.equal(rows.length, 1, rows.join('\n'));
    const named = `AUTOMODE-BLOCKED 2 rule(s) stop or ask before teamrig commands (rule deny: stop teamrig merge in ${USER_RULES}; rule ask: ask teamrig queue in ${PROJECT_RULES}): remove them in the AI CLI's settings; teamrig never edits them.`;
    assert.ok(rows[0]?.includes(named), rows.join('\n'));
  });

  it('leaves out a file the host cannot read, still naming the rules of the others', async () => {
    const kit = await installed();
    await kit.files.write(USER_RULES, 'garbage\nstop teamrig merge');
    await kit.files.write(PROJECT_RULES, 'ask teamrig queue');
    const rows = await installRows(kit, PER_FILE_BLOCKS_HOST);
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.match(rows[0] ?? '', /AUTOMODE-BLOCKED 1 rule\(s\) .*\(rule ask: ask teamrig queue in \S+block\.rules\)/u);
  });

  it('is quiet while no rules file holds a rule on teamrig', async () => {
    const kit = await installed();
    await kit.files.write(USER_RULES, 'stop other queue');
    assert.deepEqual(await installRows(kit, PER_FILE_BLOCKS_HOST), []);
  });
});

describe('the auto mode install check on Antigravity CLI settings layers', () => {
  const ANTIGRAVITY_HOST: HostSource = (given) => {
    const paths = antigravityPaths(given.platform);
    return { ...SHIPPED_HOST(given), paths, permissions: antigravityPermissions(paths, given.platform) };
  };

  it('names block rules from both CLI settings.json and shared config.json with the file holding each', async () => {
    const kit = new CliHarness(TEAM);
    const cliSettings = posix.join(USER_HOME, '.gemini', 'antigravity-cli', 'settings.json');
    const sharedConfig = posix.join(USER_HOME, '.gemini', 'config', 'config.json');
    await kit.files.write(cliSettings, JSON.stringify({ permissions: { deny: ['command(teamrig merge)'] } }));
    await kit.files.write(
      sharedConfig,
      JSON.stringify({ userSettings: { globalPermissionGrants: { ask: ['command(teamrig queue)'] } } }),
    );
    const rows = await installRows(kit, ANTIGRAVITY_HOST, { platform: 'linux' });
    assert.equal(rows.length, 1, rows.join('\n'));
    const expected =
      `AUTOMODE-BLOCKED 2 rule(s) stop or ask before teamrig commands (` +
      `permissions.deny deny: command(teamrig merge) in ${cliSettings}; ` +
      `userSettings.globalPermissionGrants.ask ask: command(teamrig queue) in ${sharedConfig}): remove them in the AI CLI's settings; teamrig never edits them.`;
    assert.ok(rows[0]?.includes(expected), rows.join('\n'));
  });

  it('skips an unreadable shared config.json and still reports rules from CLI settings.json', async () => {
    const kit = new CliHarness(TEAM);
    const cliSettings = posix.join(USER_HOME, '.gemini', 'antigravity-cli', 'settings.json');
    const sharedConfig = posix.join(USER_HOME, '.gemini', 'config', 'config.json');
    await kit.files.write(cliSettings, JSON.stringify({ permissions: { ask: ['command(teamrig queue)'] } }));
    await kit.files.write(sharedConfig, '{ not json');
    const rows = await installRows(kit, ANTIGRAVITY_HOST, { platform: 'linux' });
    assert.equal(rows.length, 1, rows.join('\n'));
    assert.ok(rows[0]?.includes(`AUTOMODE-BLOCKED 1 rule(s) stop or ask before teamrig commands (permissions.ask ask: command(teamrig queue) in ${cliSettings})`), rows.join('\n'));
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
