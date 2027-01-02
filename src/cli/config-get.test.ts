import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import { CONFIG_MIGRATIONS, type ConfigFormat } from '../config/migrate.ts';
import { CONFIG_VERSION } from '../config/types.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { CliHarness, CONFIG_PATH, TEAM } from '../testing/cli-harness.ts';
import { NO_SESSION_HOST } from '../testing/host.ts';
import { SUB_TEAMS, teamConfigOf, treeHarness } from '../testing/team-tree.ts';
import { configSchemaPathOf, schemaSettingsOf, type SchemaSettings } from './commands/config.ts';
import { loadedConfig, openTeamKit } from './kit.ts';
import type { SelfLocation } from './runtime.ts';
import { EXIT } from './runtime.ts';

const SELF: SelfLocation = { node: 'node', script: join('/', 'opt', 'teamrig', 'dist', 'cli', 'main.js'), execArgv: [] };
const SCHEMA_TEXT = await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8');
const CURRENT_TEAM: JsonRecord = { ...TEAM, configVersion: CONFIG_VERSION, messages: { maxLines: 12 } };

async function teamWithSchema(config: JsonRecord | string = CURRENT_TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
  return kit;
}

/** The rows of `config get --json` read from `file`, each checked to be an object. */
function rowsOf(stdout: readonly string[], file = CONFIG_PATH): readonly JsonRecord[] {
  assert.equal(stdout.length, 1, stdout.join('\n'));
  const parsed: unknown = JSON.parse(stdout[0] ?? '');
  assert.ok(isRecord(parsed));
  assert.equal(parsed['file'], file);
  const rows = parsed['rows'];
  assert.ok(Array.isArray(rows));
  return rows.filter(isRecord);
}

describe('config get', () => {
  it('finds the schema beside the installed CLI, or in the repository for one run from source', () => {
    assert.equal(configSchemaPathOf(SELF.script), join('/', 'opt', 'teamrig', 'config.schema.json'));
    assert.equal(configSchemaPathOf(join('/', 'repo', 'src', 'cli', 'main.ts')), join('/', 'repo', 'plugins', 'teamrig', 'config.schema.json'));
  });

  it('prints each key with its value, the default beside a changed one, and why a key is read-only', async () => {
    const result = await (await teamWithSchema()).run(['config', 'get'], { self: SELF });
    assert.equal(result.code, EXIT.ok);
    assert.ok(result.stdout.includes('messages.maxLines 12  (default 10)'));
    assert.ok(result.stdout.includes('messages.coldAfterMinutes 60'));
    assert.ok(result.stdout.includes('sessions ["lead","alpha","bravo"]  (read-only: the roster: changed only by teamrig hire, retire, rename, promote and demote)'));
    assert.ok(result.stdout.some((line) => /^budget\.targetPct .*\(.*read-only: owner gate: budget\)$/.test(line)));
  });

  it('shows ui.mode as the lead’s, and no ui.path, as teamrig ui starts only the released UI (T5129)', async () => {
    const result = await (await teamWithSchema()).run(['config', 'get', 'ui', '--json'], { self: SELF });
    assert.equal(result.code, EXIT.ok);
    const rows = rowsOf(result.stdout);
    assert.deepEqual(rows.map((row) => [row['path'], row['editable']]), [['ui.mode', true]]);
  });

  it('gives a settings screen one JSON document of the rows under a key', async () => {
    const result = await (await teamWithSchema()).run(['config', 'get', 'messages', '--json'], { self: SELF });
    assert.equal(result.code, EXIT.ok);
    const rows = rowsOf(result.stdout);
    assert.deepEqual(rows.map((row) => row['path']), ['messages.maxLines', 'messages.coldAfterMinutes']);
    assert.deepEqual([rows[0]?.['value'], rows[0]?.['default'], rows[0]?.['isDefault'], rows[0]?.['editable']], [12, 10, false, true]);
  });

  it('names the problem in a value it reads as its default', async () => {
    const result = await (await teamWithSchema({ ...CURRENT_TEAM, messages: { maxLines: 'many' } })).run(['config', 'get', 'messages.maxLines'], { self: SELF });
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout[0] ?? '', /^messages\.maxLines "many" {2}\(default 10; problem: .+, read as its default\)$/);
  });

  it('reads an older config migrated, as every command does', async () => {
    const renamed: ConfigFormat = {
      version: CONFIG_VERSION + 1,
      migrations: [
        ...CONFIG_MIGRATIONS,
        { from: CONFIG_VERSION, firstRelease: '9.0.0', apply: (config) => ({ config: { ...config, messages: { maxLines: 20 } }, changes: ['moved the line limit'] }) },
      ],
    };
    const result = await (await teamWithSchema()).run(['config', 'get', 'messages.maxLines', '--json'], { self: SELF, configFormat: renamed });
    assert.equal(rowsOf(result.stdout)[0]?.['value'], 20);
  });

  it('reads a key under a map entry the file holds, and refuses one under an entry it does not', async () => {
    const team: JsonRecord = { ...CURRENT_TEAM, delivery: { repos: { example: { mainCheckout: 'repo', shipTool: 'tools/ship' } } } };
    const held = await (await teamWithSchema(team)).run(['config', 'get', 'delivery.repos.example.shipTool'], { self: SELF });
    assert.equal(held.code, EXIT.ok);
    assert.deepEqual(held.stdout, ['delivery.repos.example.shipTool "tools/ship"  (read-only: owner gate: permissions)']);
    const entry = await (await teamWithSchema(team)).run(['config', 'get', 'delivery.repos.example', '--json'], { self: SELF });
    assert.ok(rowsOf(entry.stdout).some((row) => row['path'] === 'delivery.repos.example.mainCheckout' && row['value'] === 'repo'));
    const missing = await (await teamWithSchema(team)).run(['config', 'get', 'delivery.repos.other.shipTool'], { self: SELF });
    assert.equal(missing.code, EXIT.refused);
    assert.match(missing.stdout[0] ?? '', /the config has no key delivery\.repos\.other\.shipTool; teamrig config get lists them$/);
  });

  it('refuses an unknown key, a second key, a config it cannot read and a missing schema', async () => {
    const unknown = await (await teamWithSchema()).run(['config', 'get', 'message'], { self: SELF });
    assert.equal(unknown.code, EXIT.refused);
    assert.match(unknown.stdout[0] ?? '', /the config has no key message; teamrig config get lists them$/);
    assert.equal((await (await teamWithSchema()).run(['config', 'get', 'messages', 'register'], { self: SELF })).code, EXIT.usage);
    const unreadable = await (await teamWithSchema('{ not json')).run(['config', 'get'], { self: SELF });
    assert.equal(unreadable.code, EXIT.refused);
    assert.match(unreadable.stdout[0] ?? '', /cannot be read: .*teamrig config validate shows it$/);
    assert.equal((await new CliHarness(null).run(['config', 'get'], { self: SELF })).code, EXIT.refused);
    const noSchema = await new CliHarness(CURRENT_TEAM).run(['config', 'get'], { self: SELF });
    assert.equal(noSchema.code, EXIT.refused);
    assert.match(noSchema.stdout[0] ?? '', /no config schema at .*config\.schema\.json; reinstall teamrig$/);
  });

  it("reads another team of the caller's tree with --team, above, below or beside it (#1513)", async () => {
    const kit = await treeHarness({ messages: { maxLines: 30 } });
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    await kit.files.write(teamConfigOf('ui'), formatConfig({ ...SUB_TEAMS['ui'], messages: { maxLines: 7 } }));
    const asks: [Record<string, string>, string, unknown][] = [
      [{}, 'ui', 7],
      [{}, 'web', 10],
      [{ TEAMRIG_TEAM: 'ui' }, 'app', 30],
      [{ TEAMRIG_TEAM: 'ui' }, 'ops', 10],
      [{ TEAMRIG_TEAM: 'ui' }, 'ui', 7],
    ];
    for (const [env, team, maxLines] of asks) {
      const result = await kit.run(['config', 'get', 'messages.maxLines', '--json', '--team', team], { self: SELF, env });
      assert.equal(result.code, EXIT.ok, `${team}: ${result.stdout.join('\n')}`);
      assert.equal(rowsOf(result.stdout, team === 'app' ? CONFIG_PATH : teamConfigOf(team))[0]?.['value'], maxLines, team);
    }
  });

  it("reads a key under a map entry of the --team team's own file, not the caller's (#1513)", async () => {
    const kit = await treeHarness({ delivery: { repos: { example: { mainCheckout: 'repo', shipTool: 'tools/app-ship' } } } });
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    const repos = { example: { mainCheckout: 'repo', shipTool: 'tools/ui-ship' } };
    await kit.files.write(teamConfigOf('ui'), formatConfig({ ...SUB_TEAMS['ui'], delivery: { repos } }));
    const ui = await kit.run(['config', 'get', 'delivery.repos.example.shipTool', '--team', 'ui'], { self: SELF });
    assert.equal(ui.code, EXIT.ok, ui.stdout.join('\n'));
    assert.deepEqual(ui.stdout, ['delivery.repos.example.shipTool "tools/ui-ship"  (read-only: owner gate: permissions)']);
    const web = await kit.run(['config', 'get', 'delivery.repos.example.shipTool', '--team', 'web'], { self: SELF });
    assert.equal(web.code, EXIT.refused);
    assert.match(web.stdout[0] ?? '', /the config has no key delivery\.repos\.example\.shipTool; teamrig config get lists them$/);
  });

  it('refuses --team for a team outside the caller\'s tree, or one with no config (#1513)', async () => {
    const kit = await treeHarness();
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    await kit.files.write(teamConfigOf('other'), formatConfig({ configVersion: 1, team: { id: 'other' }, sessions: ['boss'], roles: { lead: 'boss' } }));
    const outside = await kit.run(['config', 'get', '--json', '--team', 'other'], { self: SELF });
    assert.equal(outside.code, EXIT.refused);
    assert.match(outside.stdout[0] ?? '', /team other is not in team app's tree: --team names a team above, below or beside yours$/);
    const missing = await kit.run(['config', 'get', '--json', '--team', 'nope'], { self: SELF });
    assert.equal(missing.code, EXIT.refused);
    assert.match(missing.stdout[0] ?? '', /no team nope with a config in this kit home$/);
  });

  it('with no team here, reads the team --team names from the kit home, and validates it, refusing one with no config (#2757)', async () => {
    const kit = new CliHarness(CURRENT_TEAM, null);
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    const read = await kit.run(['config', 'get', 'messages.maxLines', '--json', '--team', 'app'], { self: SELF });
    assert.equal(read.code, EXIT.ok, read.stdout.join('\n'));
    assert.equal(rowsOf(read.stdout)[0]?.['value'], 12);
    const valid = await kit.run(['config', 'validate', '--team', 'app'], { self: SELF });
    assert.deepEqual([valid.code, valid.stdout], [EXIT.ok, [`VALID ${CONFIG_PATH}`]]);
    for (const team of ['nope', '../app']) {
      for (const command of [['config', 'get'], ['config', 'validate']]) {
        const refused = await kit.run([...command, '--team', team], { self: SELF });
        assert.equal(refused.code, EXIT.refused, `${command.join(' ')} ${team}`);
        const line = refused.stdout[0] ?? '';
        assert.ok(line.endsWith(`no team ${team} with a config in this kit home`), line);
      }
    }
    for (const command of [['config', 'get'], ['config', 'validate']]) {
      const none = await kit.run(command, { self: SELF });
      assert.equal(none.code, EXIT.refused, command.join(' '));
      assert.match(none.stdout[0] ?? '', /no team here/);
    }
  });

  it('with no team here, refuses --team to an agent and to a run it cannot tell, saying nothing of the team (T8088)', async () => {
    const kit = new CliHarness(CURRENT_TEAM, null);
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    for (const command of [['config', 'get'], ['config', 'validate']]) {
      for (const team of ['app', 'nope']) {
        const agent = await kit.run([...command, '--team', team], { self: SELF, env: { CLAUDECODE: '1' } });
        assert.equal(agent.code, EXIT.refused, `${command.join(' ')} ${team}`);
        assert.match(agent.stdout[0] ?? '', /no team is found here, so --team would read any team of this kit home, .*\(CLAUDECODE is set: .*the person types it in their own terminal$/);
        const untold = await kit.run([...command, '--team', team], { self: SELF, host: NO_SESSION_HOST });
        assert.equal(untold.code, EXIT.refused, `${command.join(' ')} ${team}`);
        assert.match(untold.stdout[0] ?? '', /reading a team by --team where no team is found is for the person alone/);
      }
    }
  });

  it('shows what a project is called, and names an about block on a team under another as a problem (T8088)', async () => {
    const kit = await treeHarness({ about: { name: 'Web shop' } });
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    const named = await kit.run(['config', 'get', 'about.name', '--json'], { self: SELF });
    assert.equal(named.code, EXIT.ok, named.stdout.join('\n'));
    assert.deepEqual(rowsOf(named.stdout).map((row) => [row['path'], row['value'], row['editable']]), [['about.name', 'Web shop', true]]);
    await kit.files.write(teamConfigOf('ui'), formatConfig({ ...SUB_TEAMS['ui'], about: { name: 'Screens' } }));
    const child = await kit.run(['config', 'validate', '--team', 'ui'], { self: SELF });
    assert.equal(child.code, EXIT.failed, child.stdout.join('\n'));
    assert.ok(child.stdout.some((line) => line.includes('is read only on a root team, and this team is under web')), child.stdout.join('\n'));
  });

  it('validates another team of the caller\'s tree with --team, and refuses one outside it (#2757)', async () => {
    const kit = await treeHarness();
    await kit.files.write(teamConfigOf('other'), formatConfig({ configVersion: 1, team: { id: 'other' }, sessions: ['boss'], roles: { lead: 'boss' } }));
    const ui = await kit.run(['config', 'validate', '--team', 'ui'], { self: SELF });
    // The sub-team's bare config may draw warnings; what counts here is that ui's own file was read.
    assert.equal(ui.code, EXIT.ok, ui.stdout.join('\n'));
    assert.ok(ui.stdout.some((line) => line.startsWith(`VALID ${teamConfigOf('ui')}`)), ui.stdout.join('\n'));
    const outside = await kit.run(['config', 'validate', '--team', 'other'], { self: SELF });
    assert.equal(outside.code, EXIT.refused, outside.stdout.join('\n'));
    assert.match(outside.stdout[0] ?? '', /team other is not in team app's tree/);
  });

});

describe('schemaSettingsOf', () => {
  async function settingsOf(kit: CliHarness): Promise<SchemaSettings | undefined> {
    const runtime = kit.runtime({ self: SELF });
    return schemaSettingsOf(runtime, loadedConfig(await openTeamKit(runtime)));
  }

  it('gives the schema beside the CLI with its rows read against the team file', async () => {
    const settings = await settingsOf(await teamWithSchema());
    assert.deepEqual(settings?.schema, JSON.parse(SCHEMA_TEXT));
    assert.equal(settings?.rows.find((row) => row.path === 'messages.maxLines')?.value, 12);
    assert.equal(settings?.rows.find((row) => row.path === 'messages.coldAfterMinutes')?.isDefault, true);
  });

  it('gives nothing, and refuses nothing, where the schema file is missing or holds no JSON object', async () => {
    const kit = new CliHarness(CURRENT_TEAM);
    assert.equal(await settingsOf(kit), undefined);
    for (const text of ['[1]', '{ not json']) {
      await kit.files.write(configSchemaPathOf(SELF.script), text);
      assert.equal(await settingsOf(kit), undefined);
    }
  });
});
