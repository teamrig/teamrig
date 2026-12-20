import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PERMISSIONS_CONTRACT, type PermissionsWorld } from '../../../conformance/index.ts';
import { isRecord, isStringArray, type JsonRecord } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';
import { hostPaths } from './paths.ts';
import { antigravityPermissions as permissionsOver } from './permissions.ts';

const antigravityPermissions = permissionsOver(hostPaths('linux'), 'linux');

describe('antigravityPermissions', () => {
  it('names permissions.allow, permissions.deny, and has no trusted routes', () => {
    assert.equal(antigravityPermissions.allowSetting, 'permissions.allow');
    assert.equal(antigravityPermissions.denySetting, 'permissions.deny');
    assert.equal(antigravityPermissions.routes, undefined);
  });

  it('reads allow, deny, and toolPermission bypass from settings and refuses malformed shapes', () => {
    assert.deepEqual(antigravityPermissions.read({}), { allow: { ok: true, value: [] }, deny: [], bypass: undefined });
    assert.deepEqual(
      antigravityPermissions.read({ toolPermission: 'always-proceed', permissions: { allow: ['command(git *)'], deny: ['read_file(.env)', 42] } }),
      { allow: { ok: true, value: ['command(git *)'] }, deny: ['read_file(.env)'], bypass: 'toolPermission is always-proceed' },
    );
    assert.deepEqual(
      antigravityPermissions.read({ permissions: { allow: ['command(*)'] } }).bypass,
      'permissions.allow contains command(*)',
    );
    assert.deepEqual(
      antigravityPermissions.read({ toolPermission: 'always-proceed', permissions: { allow: ['command(*)'] } }).bypass,
      'toolPermission is always-proceed, permissions.allow contains command(*)',
    );
    assert.equal(antigravityPermissions.read({ permissions: { allow: ['command(echo *)'] } }).bypass, undefined);
    assert.deepEqual(antigravityPermissions.read({ permissions: [] }).allow, { ok: false, problem: 'permissions is not an object' });
    assert.deepEqual(antigravityPermissions.read({ permissions: { allow: [1] } }).allow, { ok: false, problem: 'permissions.allow is not a list of texts' });
  });

  it('writes allow while preserving other settings and refuses non-object permissions', () => {
    assert.deepEqual(
      antigravityPermissions.writeAllow({ theme: 'dark', permissions: { deny: ['read_file(.env)'] } }, ['command(npm test *)']),
      { ok: true, value: { theme: 'dark', permissions: { deny: ['read_file(.env)'], allow: ['command(npm test *)'] } } },
    );
    assert.deepEqual(antigravityPermissions.writeAllow({ permissions: 'bad' }, []), { ok: false, problem: 'permissions is not an object' });
  });

  it('produces proven denyLines with no ~ or *, adds absolute home lines when userHome is given, and empty prefixAllowRules', () => {
    const denySupport = declaration.manifest['permissions.deny-lines'];
    assert.equal(denySupport.kind, 'partial');
    assert.ok(denySupport.notice.includes('~') && denySupport.notice.includes('*'));
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      const home = platform === 'win32' ? 'C:\\people\\sam' : '/people/sam';
      const base = antigravityPermissions.denyLines(platform, '');
      const withHome = antigravityPermissions.denyLines(platform, home);
      assert.equal(base.includes('read_file(.env)'), true);
      assert.equal(base.includes('command(set)'), true);
      assert.equal(withHome.length > base.length, true);
      assert.equal(
        withHome.includes(platform === 'win32' ? 'read_file(C:\\people\\sam\\AppData\\Roaming\\GitHub CLI\\hosts.yml)' : 'read_file(/people/sam/.config/gh/hosts.yml)'),
        true,
      );
      assert.equal(
        withHome.includes(platform === 'win32' ? 'read_file(C:\\people\\sam\\.aws\\credentials)' : 'read_file(/people/sam/.aws/credentials)'),
        true,
      );
      for (const lines of [base, withHome]) {
        assert.deepEqual(
          lines.filter((line) => line.includes('~') || line.includes('*')),
          [],
          `${platform} denyLines must not contain ~ or * while agy 1.5.14 does not match them`,
        );
      }
    }
    assert.deepEqual(antigravityPermissions.prefixAllowRules('teamrig list'), []);
  });

  it('denies every default ssh private key name in the home folder, ecdsa and dsa too (T6452)', () => {
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      const home = platform === 'win32' ? 'C:\\people\\sam' : '/people/sam';
      const sep = platform === 'win32' ? '\\' : '/';
      const lines = antigravityPermissions.denyLines(platform, home);
      for (const key of ['id_rsa', 'id_ecdsa', 'id_ed25519', 'id_dsa']) {
        const line = `read_file(${home}${sep}.ssh${sep}${key})`;
        assert.equal(lines.includes(line), true, `${platform} denyLines lack ${line}`);
      }
    }
  });
});

const permissionsWorld: PermissionsWorld = {
  settings: ({ allow, deny, bypass }) => ({
    theme: 'dark',
    permissions: {
      ...(allow === undefined ? {} : { allow: [...allow] }),
      ...(deny === undefined ? {} : { deny: [...deny] }),
    },
    ...(bypass === true ? { toolPermission: 'always-proceed' } : {}),
  }),
  allowOf: (settings: JsonRecord) => {
    const permissions = settings['permissions'];
    if (!isRecord(permissions)) return undefined;
    const allow = permissions['allow'];
    return isStringArray(allow) ? allow : undefined;
  },
  routes: () => ({ theme: 'dark' }),
  routesOf: () => undefined,
  allowRules: { wide: 'command(*)', exact: 'command(git status)' },
  blocking: (command) => ({ theme: 'dark', permissions: { deny: [`command(${command})`] } }),
};

describe('antigravityPermissions: the rules that block a teamrig command (T6904)', () => {
  const { blockRules } = antigravityPermissions;
  if (blockRules === undefined) throw new Error('Antigravity CLI lists no block rules');

  /** The rules found, as effect, setting and rule. */
  const found = (settings: JsonRecord): string[] =>
    blockRules(settings, 'teamrig').map((rule) => `${rule.effect} ${rule.setting}: ${rule.rule}`);

  it('lists deny then ask rules on teamrig or one of its lines, and command(*), which reaches every command', () => {
    const settings = {
      permissions: {
        ask: ['command(teamrig merge)', 'command(*)'],
        deny: ['read_file(.env)', 'command(teamrig queue)', ' command( Teamrig ) '],
        allow: ['command(teamrig list)'],
      },
    };
    assert.deepEqual(found(settings), [
      'deny permissions.deny: command(teamrig queue)',
      'deny permissions.deny:  command( Teamrig ) ',
      'ask permissions.ask: command(teamrig merge)',
      'ask permissions.ask: command(*)',
    ]);
  });

  it('lists no rule with a * past the bare command(*): agy 1.5.14 never fired one', () => {
    assert.deepEqual(found({ permissions: { deny: ['command(teamrig *)', 'command(*teamrig*)', 'command(team* queue)'] } }), []);
  });

  it('lists nothing for other programs, other tools, an allow rule or a setting of another shape', () => {
    assert.deepEqual(found({ permissions: { deny: ['command(git push)', 'command(teamrigx queue)', 'read_file(teamrig)', 'command'] } }), []);
    assert.deepEqual(found({ permissions: { allow: ['command(teamrig queue)'] } }), []);
    assert.deepEqual(found({ permissions: { deny: 'command(teamrig queue)', ask: [42] } }), []);
    assert.deepEqual(found({ permissions: [] }), []);
    assert.deepEqual(found({}), []);
  });

  it('lists deny and ask rules from shared config.json userSettings.globalPermissionGrants', () => {
    const shared = {
      userSettings: {
        globalPermissionGrants: {
          deny: ['read_file(.env)', 'command(teamrig queue)'],
          ask: ['command(teamrig merge)', 'command(*)'],
          allow: ['command(teamrig list)'],
        },
      },
    };
    assert.deepEqual(found(shared), [
      'deny userSettings.globalPermissionGrants.deny: command(teamrig queue)',
      'ask userSettings.globalPermissionGrants.ask: command(teamrig merge)',
      'ask userSettings.globalPermissionGrants.ask: command(*)',
    ]);
    assert.deepEqual(found({ userSettings: 'bad' }), []);
    assert.deepEqual(found({ userSettings: { globalPermissionGrants: { deny: ['command(teamrig *)'], ask: 'command(teamrig)' } } }), []);
  });
});

describe('antigravityPermissions: settings layers and per-file denyRules', () => {
  it('places both CLI settings.json and shared config.json on every platform', () => {
    const placePaths = (platform: NodeJS.Platform, home: string, project: string): readonly string[] =>
      permissionsOver(hostPaths(platform), platform)
        .denyRules.places(home, project)
        .map((place) => `${place.loads} ${place.kind === 'file' ? place.path : place.folder}`);

    assert.deepEqual(placePaths('linux', '/people/ada', '/work/app'), [
      'always /people/ada/.gemini/antigravity-cli/settings.json',
      'always /people/ada/.gemini/config/config.json',
    ]);
    assert.deepEqual(placePaths('darwin', '/people/ada', '/work/app'), [
      'always /people/ada/.gemini/antigravity-cli/settings.json',
      'always /people/ada/.gemini/config/config.json',
    ]);
    assert.deepEqual(placePaths('win32', 'C:\\people\\ada', 'C:\\work\\app'), [
      'always C:\\people\\ada\\.gemini\\antigravity-cli\\settings.json',
      'always C:\\people\\ada\\.gemini\\config\\config.json',
    ]);
  });

  it('reads block rules from shared config.json while keeping denyRules.read to permissions.deny alone', () => {
    const { denyRules } = antigravityPermissions;
    assert.ok(denyRules.blockRules !== undefined);
    const sharedText = JSON.stringify({
      userSettings: {
        globalPermissionGrants: {
          deny: ['read_file(.env)', 'command(teamrig queue)'],
          ask: ['command(teamrig merge)'],
        },
      },
    });
    // Shared config.json grants are kept for AUTOMODE-BLOCKED only, not counted as holding secret deny lines.
    assert.deepEqual(denyRules.read(sharedText), { ok: true, value: [] });
    assert.deepEqual(denyRules.read(JSON.stringify({ permissions: { deny: ['read_file(.env)'] } })), {
      ok: true,
      value: ['read_file(.env)'],
    });
    assert.deepEqual(denyRules.blockRules(sharedText, 'teamrig'), {
      ok: true,
      value: [
        { setting: 'userSettings.globalPermissionGrants.deny', rule: 'command(teamrig queue)', effect: 'deny' },
        { setting: 'userSettings.globalPermissionGrants.ask', rule: 'command(teamrig merge)', effect: 'ask' },
      ],
    });
    const invalid = denyRules.blockRules('{ secret-value', 'teamrig');
    assert.equal(invalid.ok, false);
    assert.ok(!invalid.ok && !invalid.problem.includes('secret-value'));
  });
});

describe('antigravityPermissions conformance', () => {
  for (const one of PERMISSIONS_CONTRACT.cases.filter((c) => c.features.includes('permissions.deny-lines'))) {
    it(one.title, () => one.run({ port: antigravityPermissions, world: permissionsWorld }));
  }
});
