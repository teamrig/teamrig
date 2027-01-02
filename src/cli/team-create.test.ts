import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { FakePathProbe } from '../testing/fake-processes.ts';
import { hostRestricting, hostTelling, hostTitledBy, NO_PATHS_HOST, NO_SESSION_HOST, TEST_PROGRAM, testTitleSwitch } from '../testing/host.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { APP, CliHarness, KIT, POINTER, TEAM, USER_HOME, type CliResult } from '../testing/cli-harness.ts';
import { CONFIG_VERSION } from '../config/types.ts';
import type { PointerGit, PointerInGit } from '../setup/pointer-ignore.ts';
import type { SessionStart } from '../ports/host/index.ts';
import { EXIT } from './runtime.ts';

const SHOP = resolve('/', 'w', 'shop');
const SHOP_CONFIG = join(KIT, 'teams', 'shop', 'config.json');
const SHOP_POINTER = join(SHOP, '.teamrig.json');
const SHOP_EXCLUDE = join(SHOP, '.git', 'info', 'exclude');
const ADDED = `.teamrig.json to ${SHOP_EXCLUDE}: git ignores it in this clone only, as the team it names exists on this machine only`;
const FOLDERS = new FakePathProbe({ folders: [SHOP, APP] });
const CREATE = ['team', 'create', 'shop', '--sessions', 'api,web', '--project', SHOP];
const NEXT = 'Next: teamrig add --session lead --owner <id> --priority p<n> --title "<first task>" --description "<what and why>" for each session, then teamrig open <id> for each.';
const SETTINGS = join(USER_HOME, '.claude', 'settings.json');
const TITLE_SWITCH = `type \`teamrig install\` in your own terminal, answer its yes (it first shows each change, "CLAUDE_CODE_DISABLE_TERMINAL_TITLE": "1" under "env" in ${SETTINGS} among them) and restart Claude Code, so it stops writing its own title over the circle (tabs of projects outside teamrig then keep the terminal's title)`;

const SETUP_ADDED = 'ADDED T1 Set up the team, in progress, owner lead: close it with teamrig set T1 --status done once every session runs its first task';
const SETUP_KEPT = "UNCHANGED T1 Set up the team (in-progress, owner lead): the task list already has the team's setup";

/** What team create says of `team`'s tab status where Claude Code still writes the tab title, as the harness's empty env has it. */
function tabNote(team: string): string {
  return `NOTE each tab of team ${team} shows a colored circle before its title for what its session is doing once you ${TITLE_SWITCH}`;
}

/** Files where another process writes the shop pointer just before this run does. */
class PointerRace extends MemoryFiles {
  override async createExclusive(path: string, text: string): Promise<boolean> {
    if (path === SHOP_POINTER) {
      await super.createExclusive(path, '{"team": "other"}');
    }
    return super.createExclusive(path, text);
  }
}

/** Git that gives every pointer the same answer. */
function pointerGit(answer: PointerInGit): PointerGit {
  return { state: () => answer };
}

/** The run's auto mode step for team shop, checked to name the settings file, what it lacks and the line to type (T6902). */
function autoModeLine(result: CliResult, team = 'shop'): string {
  const line = result.stdout.find((text) => text.startsWith('AUTOMODE-')) ?? '';
  assert.ok(line.startsWith(`AUTOMODE-MISSING ${SETTINGS} lacks team ${team}'s auto mode lines and `), line);
  assert.ok(line.includes('Type `teamrig automode install --yes` once on this machine'), line);
  return line;
}

function create(kit: CliHarness, argv: readonly string[] = CREATE, env: Record<string, string> = {}, cwd?: string): Promise<CliResult> {
  return kit.run(argv, { probe: FOLDERS, env, ...(cwd === undefined ? {} : { cwd }) });
}

describe('teamrig team create', () => {
  it('writes the config and the pointer, and the new team works at once', async () => {
    const kit = new CliHarness(null, null);
    const result = await create(kit);
    assert.deepEqual(result, {
      code: EXIT.ok,
      stdout: [`CREATED ${SHOP_CONFIG}`, `CREATED ${SHOP_POINTER}`, tabNote('shop'), SETUP_ADDED, 'Team shop: lead lead, sessions api, web.', autoModeLine(result), NEXT],
      stderr: [],
    });
    assert.deepEqual(JSON.parse((await kit.files.read(SHOP_CONFIG)) ?? ''), {
      configVersion: CONFIG_VERSION,
      team: { id: 'shop' },
      sessions: ['lead', 'api', 'web'],
      roles: { lead: 'lead' },
      tabStatus: { enabled: true },
    });
    assert.deepEqual(JSON.parse((await kit.files.read(SHOP_POINTER)) ?? ''), { team: 'shop' });
    const who = await kit.run(['who'], { cwd: join(SHOP, 'src') });
    assert.deepEqual(who.stdout, ['lead shop-lead (lead)', 'api shop-api', 'web shop-web']);
    const tasks = await kit.run(['list', '--session', 'lead'], { cwd: SHOP });
    assert.deepEqual(tasks.stdout.filter((line) => line.startsWith('T')).length, 1);
    assert.match(tasks.stdout.find((line) => line.startsWith('T1 ')) ?? '', /in-progress.*Set up the team/);
  });

  it('writes nothing and succeeds when run again with the same team', async () => {
    const kit = new CliHarness(null, null);
    await create(kit);
    const again = await create(kit, ['team', 'create', 'shop', '--sessions', 'web, lead ,api', '--project', SHOP]);
    assert.deepEqual(again.stdout, [
      `UNCHANGED ${SHOP_CONFIG}: team shop already has these sessions`,
      `UNCHANGED ${SHOP_POINTER}: the project is already tied to team shop`,
      tabNote('shop'),
      SETUP_KEPT,
      'Team shop: lead lead, sessions web, api.',
      autoModeLine(again),
      NEXT,
    ]);
    assert.equal(again.code, EXIT.ok);
  });

  it('names no auto mode step once automode install wrote the team its lines, nor on a host whose settings it does not know (T6902)', async () => {
    const kit = new CliHarness(null, null);
    await create(kit);
    const install = await kit.run(['automode', 'install', '--yes'], { probe: FOLDERS, cwd: SHOP });
    assert.equal(install.code, EXIT.ok, install.stderr.join('\n'));
    const again = await create(kit);
    assert.deepEqual(again.stdout.filter((line) => line.startsWith('AUTOMODE-')), []);
    assert.equal(again.stdout.at(-1), NEXT);
    const unknown = await kit.run(['team', 'create', 'app2', '--sessions', 'one', '--project', APP], { probe: FOLDERS, host: NO_PATHS_HOST });
    assert.equal(unknown.code, EXIT.ok, unknown.stderr.join('\n'));
    assert.deepEqual(unknown.stdout.filter((line) => line.startsWith('AUTOMODE-')), []);
  });

  it('with --new refuses a team whose config is already there, and writes nothing', async () => {
    const kit = new CliHarness(null, null);
    await create(kit);
    const before = await kit.files.read(SHOP_CONFIG);
    const again = await create(kit, [...CREATE, '--new']);
    assert.deepEqual(
      [again.code, again.stdout],
      [EXIT.refused, [`REFUSED team shop already exists at ${SHOP_CONFIG}; --new creates a team only where none is`]],
    );
    assert.equal(await kit.files.read(SHOP_CONFIG), before);
  });

  it('with --new creates a team where none is', async () => {
    const kit = new CliHarness(null, null);
    const result = await create(kit, [...CREATE, '--new']);
    assert.deepEqual([result.code, result.stdout.slice(0, 2)], [EXIT.ok, [`CREATED ${SHOP_CONFIG}`, `CREATED ${SHOP_POINTER}`]]);
  });

  it('prints what it would write on a dry run, and writes nothing', async () => {
    const kit = new CliHarness(null, null);
    const result = await create(kit, [...CREATE, '--dry-run', '--lead', 'boss']);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, [
      'DRY RUN nothing is written',
      `WOULD CREATE ${SHOP_CONFIG}:`,
      '{',
      `  "configVersion": ${CONFIG_VERSION},`,
      '  "team": {',
      '    "id": "shop"',
      '  },',
      '  "sessions": [',
      '    "boss",',
      '    "api",',
      '    "web"',
      '  ],',
      '  "roles": {',
      '    "lead": "boss"',
      '  },',
      '  "tabStatus": {',
      '    "enabled": true',
      '  }',
      '}',
      `WOULD CREATE ${SHOP_POINTER}:`,
      '{',
      '  "team": "shop"',
      '}',
      tabNote('shop'),
      'WOULD ADD Set up the team, in progress, owner boss',
    ]);
    assert.equal(await kit.files.read(SHOP_CONFIG), undefined);
    assert.equal(await kit.files.read(SHOP_POINTER), undefined);
  });

  it('keeps the new pointer out of git in this clone, and says so', async () => {
    const kit = new CliHarness(null, null);
    const result = await kit.run(CREATE, { probe: FOLDERS, pointerGit: pointerGit({ kind: 'open', exclude: SHOP_EXCLUDE }) });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout.slice(0, 3), [`CREATED ${SHOP_CONFIG}`, `CREATED ${SHOP_POINTER}`, `ADDED ${ADDED}`]);
    assert.equal(await kit.files.read(SHOP_EXCLUDE), '.teamrig.json\n');
  });

  it('says on a dry run what it would add to the exclude file, and adds nothing', async () => {
    const kit = new CliHarness(null, null);
    const result = await kit.run([...CREATE, '--dry-run'], { probe: FOLDERS, pointerGit: pointerGit({ kind: 'open', exclude: SHOP_EXCLUDE }) });
    assert.deepEqual(result.stdout.slice(-3, -1), [`WOULD ADD ${ADDED}`, tabNote('shop')]);
    assert.equal(await kit.files.read(SHOP_EXCLUDE), undefined);
  });

  it("keeps an earlier run's pointer out of git on a repeat, and leaves a committed or ignored one as it is", async () => {
    const kit = new CliHarness(null, null);
    await create(kit);
    const open = await kit.run(CREATE, { probe: FOLDERS, pointerGit: pointerGit({ kind: 'open', exclude: SHOP_EXCLUDE }) });
    assert.deepEqual(open.stdout.slice(1, 3), [`UNCHANGED ${SHOP_POINTER}: the project is already tied to team shop`, `ADDED ${ADDED}`]);
    assert.equal(await kit.files.read(SHOP_EXCLUDE), '.teamrig.json\n');
    const ignored = await kit.run(CREATE, { probe: FOLDERS, pointerGit: pointerGit({ kind: 'ignored' }) });
    assert.equal(ignored.stdout[2], `UNCHANGED ${SHOP_POINTER} in git: git already ignores it`);
    const tracked = await kit.run(CREATE, { probe: FOLDERS, pointerGit: pointerGit({ kind: 'tracked' }) });
    assert.equal(
      tracked.stdout[2],
      `UNCHANGED ${SHOP_POINTER} in git: it is committed, so every clone gets it; to keep it on this machine only, run git rm --cached .teamrig.json and commit`,
    );
    assert.equal(await kit.files.read(SHOP_EXCLUDE), '.teamrig.json\n', 'a kept pointer adds no second line');
  });

  it('says tab status is on where Claude Code leaves the tab title to hooks, and names what a kept config lacks', async () => {
    const kit = new CliHarness(null, null);
    const titleOff = { CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1' };
    const created = await create(kit, CREATE, titleOff);
    assert.equal(
      created.stdout[2],
      'TAB STATUS on: each tab of team shop shows a colored circle before its title for what its session is doing: green ready, yellow working, orange waiting on you',
    );
    await kit.files.write(SHOP_CONFIG, JSON.stringify({ configVersion: CONFIG_VERSION, team: { id: 'shop' }, sessions: ['lead', 'api', 'web'], roles: { lead: 'lead' } }));
    const kept = await create(kit, CREATE, titleOff);
    assert.equal(
      kept.stdout[2],
      `NOTE each tab of team shop shows a colored circle before its title for what its session is doing once you set "tabStatus": { "enabled": true } in ${SHOP_CONFIG}`,
    );
    assert.equal(JSON.parse((await kit.files.read(SHOP_CONFIG)) ?? '')['tabStatus'], undefined, 'a repeat leaves a kept config as it is');
  });

  it("names in its tab note the switch the host's hook port names, and its program, else says tab status is on", async () => {
    const settable = hostTitledBy({ ...testTitleSwitch('OTHER_TITLE_OFF'), settingsEnv: 'environment' });
    const other = await new CliHarness(null, null).run(CREATE, { probe: FOLDERS, host: settable });
    assert.equal(other.code, EXIT.ok, other.stderr.join('\n'));
    assert.match(other.stdout[2] ?? '', new RegExp(`once you type .teamrig install. .+"OTHER_TITLE_OFF": "yes" under "environment" in .+ and restart ${TEST_PROGRAM}, so it stops`, 'u'));
    const unset = await new CliHarness(null, null).run(CREATE, { probe: FOLDERS, host: hostTitledBy(testTitleSwitch('OTHER_TITLE_OFF')) });
    assert.match(unset.stdout[2] ?? '', /once you set OTHER_TITLE_OFF=yes in the environment/u, 'a host with no settings key for the switch is not sent to its settings');
    const untitled = await new CliHarness(null, null).run(CREATE, { probe: FOLDERS, host: hostTitledBy(undefined) });
    assert.match(untitled.stdout[2] ?? '', /^TAB STATUS on: /u, 'a host that writes no title of its own leaves it to the hooks');
  });

  it('creates the team on a host whose folders teamrig does not know, its tab note naming the switch and no settings file', async () => {
    const kit = new CliHarness(null, null);
    const result = await kit.run(CREATE, { probe: FOLDERS, host: NO_PATHS_HOST });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout.slice(0, 2), [`CREATED ${SHOP_CONFIG}`, `CREATED ${SHOP_POINTER}`]);
    assert.equal(
      result.stdout[2],
      "NOTE each tab of team shop shows a colored circle before its title for what its session is doing once you set CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1 in the environment the team's sessions start in and restart them, so the host stops writing its own title over the circle",
    );
  });

  it('names the host it runs on in the new config when that is not the default host', async () => {
    const kit = new CliHarness(null, null);
    const codex = { name: 'Some CLI', ports: NO_PATHS_HOST, sessionVariables: { marks: [], identity: [] }, repoGlobs: [] };
    const result = await kit.run(CREATE, { probe: FOLDERS, host: NO_PATHS_HOST, shippedHosts: { 'codex-cli': codex } });
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    const config: unknown = JSON.parse((await kit.files.read(SHOP_CONFIG)) ?? '');
    assert.ok(typeof config === 'object' && config !== null && 'hosts' in config, 'the config names its hosts');
    assert.deepEqual(config.hosts, ['codex-cli']);
  });

  describe('with --sandbox and --approval (T6012)', () => {
    /** Each part as `--<part> <value>`: a host's spelling, so the spec knows no real host's flag. */
    const spelled = (start: SessionStart): readonly string[] => [
      ...(start.sandbox === undefined ? [] : ['--sandbox', start.sandbox]),
      ...(start.approval === undefined ? [] : ['--approval', start.approval]),
    ];
    const RESTRICTED = [...CREATE, '--sandbox', 'workspace-write', '--approval', 'never'];

    it("writes them as the new team's open.restriction on a host that passes them", async () => {
      const kit = new CliHarness(null, null);
      const host = hostRestricting({ sandboxes: ['read-only', 'workspace-write', 'none'], approvals: ['on-request', 'never'] }, spelled);
      const result = await kit.run(RESTRICTED, { probe: FOLDERS, host });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      const config: unknown = JSON.parse((await kit.files.read(SHOP_CONFIG)) ?? '');
      assert.ok(typeof config === 'object' && config !== null && 'open' in config, 'the config names its restriction');
      assert.deepEqual(config.open, { restriction: { sandbox: 'workspace-write', approval: 'never' } });
      const again = await kit.run([...CREATE, '--sandbox', 'read-only'], { probe: FOLDERS, host });
      assert.deepEqual([again.code, again.stdout], [
        EXIT.refused,
        [`REFUSED team shop already exists at ${SHOP_CONFIG} under another open.restriction; --sandbox, --approval and --network are written only for a new team, so change that config by hand`],
      ]);
    });

    it('writes --network as open.restriction.network on a host that pins it, and a repeat under another network is refused', async () => {
      const kit = new CliHarness(null, null);
      const host = hostRestricting({ sandboxes: ['workspace-write'], approvals: ['never'], network: true }, spelled);
      const result = await kit.run([...RESTRICTED, '--network', 'off'], { probe: FOLDERS, host });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
      const config: unknown = JSON.parse((await kit.files.read(SHOP_CONFIG)) ?? '');
      assert.ok(typeof config === 'object' && config !== null && 'open' in config, 'the config names its restriction');
      assert.deepEqual(config.open, { restriction: { sandbox: 'workspace-write', approval: 'never', network: false } });
      const again = await kit.run([...RESTRICTED, '--network', 'on'], { probe: FOLDERS, host });
      assert.equal(again.code, EXIT.refused);
    });

    it('refuses --network on a host that cannot pin the network, and writes nothing', async () => {
      const kit = new CliHarness(null, null);
      const host = hostRestricting({ sandboxes: ['workspace-write'], approvals: ['never'] }, spelled);
      const result = await kit.run([...RESTRICTED, '--network', 'on'], { probe: FOLDERS, host });
      assert.deepEqual([result.code, result.stdout], [
        EXIT.refused,
        ["REFUSED this AI CLI cannot start a session under network on, so the team's sessions could not open; leave the flag out to keep the AI CLI's own config"],
      ]);
      assert.equal(await kit.files.read(SHOP_CONFIG), undefined);
    });

    it('refuses --network without --sandbox workspace-write even on a host that pins it, and writes nothing (T6085 F4)', async () => {
      const kit = new CliHarness(null, null);
      const host = hostRestricting({ sandboxes: ['read-only', 'workspace-write'], approvals: ['never'], network: true }, spelled);
      const result = await kit.run([...CREATE, '--approval', 'never', '--network', 'off'], { probe: FOLDERS, host });
      assert.deepEqual([result.code, result.stdout], [
        EXIT.refused,
        ["REFUSED this AI CLI cannot start a session under network off without sandbox workspace-write, so the team's sessions could not open; leave the flag out to keep the AI CLI's own config"],
      ]);
      assert.equal(await kit.files.read(SHOP_CONFIG), undefined);
    });

    it('refuses a restriction the host cannot pass, and writes nothing', async () => {
      const kit = new CliHarness(null, null);
      const host = hostRestricting({ sandboxes: ['read-only', 'workspace-write', 'none'], approvals: ['on-request'] }, spelled);
      const result = await kit.run(RESTRICTED, { probe: FOLDERS, host });
      assert.deepEqual([result.code, result.stdout], [
        EXIT.refused,
        ["REFUSED this AI CLI cannot start a session under approval never, so the team's sessions could not open; leave the flag out to keep the AI CLI's own config"],
      ]);
      assert.equal(await kit.files.read(SHOP_CONFIG), undefined);
    });

    it('reads a sandbox kind or approval word the config would refuse as a usage error', async () => {
      const cases: [readonly string[], string][] = [
        [[...CREATE, '--sandbox', 'danger-full-access'], '--sandbox "danger-full-access": expected one of read-only, workspace-write, none'],
        [[...CREATE, '--approval', 'Never'], '--approval "Never": expected a word of lowercase letters and hyphens'],
        [[...CREATE, '--network', 'yes'], '--network "yes": expected on or off'],
        [[...CREATE, '--network', 'constructor'], '--network "constructor": expected on or off'],
      ];
      for (const [argv, message] of cases) {
        const result = await create(new CliHarness(null, null), argv);
        assert.equal(result.code, EXIT.usage, argv.join(' '));
        assert.ok(result.stderr[0]?.startsWith(message), result.stderr[0]);
      }
    });
  });

  it("says on a repeat's dry run what it keeps, and gives a team already at work no setup task", async () => {
    const kit = new CliHarness(null, null);
    await create(kit);
    const dry = await create(kit, [...CREATE, '--dry-run']);
    assert.equal(dry.stdout.at(-1), SETUP_KEPT);
    const working = new CliHarness(null, null);
    await working.files.write(SHOP_CONFIG, JSON.stringify({ configVersion: CONFIG_VERSION, team: { id: 'shop' }, sessions: ['lead', 'api', 'web'], roles: { lead: 'lead' } }));
    await working.files.write(SHOP_POINTER, '{"team": "shop"}');
    const asLead = { probe: FOLDERS, cwd: SHOP, env: { TEAMRIG_SESSION: 'lead' } };
    const first = await working.run(['add', '--owner', 'api', '--priority', 'p2', '--title', 'Ship the form', '--description', 'the signup form'], asLead);
    assert.equal(first.code, EXIT.ok, first.stdout.join(' | '));
    const again = await create(working);
    assert.equal(again.stdout.some((line) => line.includes('Set up the team')), false);
    const tasks = await working.run(['list', '--status', 'all'], asLead);
    assert.deepEqual(tasks.stdout.filter((line) => /^T\d+ /.test(line)).length, 1);
  });

  it('takes the folder Claude Code started in, else the current folder', async () => {
    const fromEnv = new CliHarness(null, null);
    await create(fromEnv, ['team', 'create', 'shop', '--sessions', 'api'], { CLAUDE_PROJECT_DIR: SHOP }, APP);
    assert.notEqual(await fromEnv.files.read(SHOP_POINTER), undefined);
    const fromCwd = new CliHarness(null, null);
    await create(fromCwd, ['team', 'create', 'shop', '--sessions', 'api'], { CLAUDE_PROJECT_DIR: ' ' }, SHOP);
    assert.notEqual(await fromCwd.files.read(SHOP_POINTER), undefined);
  });

  it('asks the running host for the folder the session started in, and takes the current folder on a host telling none', async () => {
    const argv = ['team', 'create', 'shop', '--sessions', 'api'];
    const told = new CliHarness(null, null);
    await told.run(argv, { probe: FOLDERS, env: { CLAUDE_PROJECT_DIR: APP }, cwd: APP, host: hostTelling({ projectDir: SHOP }) });
    assert.notEqual(await told.files.read(SHOP_POINTER), undefined);
    const untold = new CliHarness(null, null);
    await untold.run(argv, { probe: FOLDERS, env: { CLAUDE_PROJECT_DIR: APP }, cwd: SHOP, host: NO_SESSION_HOST });
    assert.notEqual(await untold.files.read(SHOP_POINTER), undefined);
  });

  it('refuses another team of the same id, or a project tied to another team', async () => {
    const kit = new CliHarness(TEAM);
    const sameId = await create(kit, ['team', 'create', 'app', '--sessions', 'api', '--project', SHOP]);
    assert.deepEqual(sameId.stdout, [
      `REFUSED team app already exists at ${join(KIT, 'teams', 'app', 'config.json')} with sessions lead, alpha, bravo (lead lead, no parent); choose another team name, or change that config by hand`,
    ]);
    const tied = await create(kit, ['team', 'create', 'shop', '--sessions', 'api', '--project', APP]);
    assert.deepEqual(tied.stdout, [`REFUSED ${APP} is already tied to team app by ${POINTER}; give another --project, or remove that pointer first`]);
    assert.deepEqual([sameId.code, tied.code], [EXIT.refused, EXIT.refused]);
    assert.equal(await kit.files.read(SHOP_POINTER), undefined);
    assert.equal(await kit.files.read(SHOP_CONFIG), undefined);
  });

  it('hangs a sub-team under a parent in the same project, its sessions reached through $TEAMRIG_TEAM', async () => {
    const kit = new CliHarness(TEAM);
    const web = join(KIT, 'teams', 'web', 'config.json');
    const result = await create(kit, ['team', 'create', 'web', '--sessions', 'front,back', '--parent', 'app', '--project', APP]);
    assert.deepEqual(result, {
      code: EXIT.ok,
      stdout: [
        `CREATED ${web}`,
        `UNCHANGED ${POINTER}: the project stays tied to team app, in the same tree as web; open web's sessions with teamrig open web/<id>`,
        tabNote('web'),
        'Team web, under team app: lead lead, sessions front, back.',
        autoModeLine(result, 'web'),
        "Next: app's lead runs teamrig add --team web --priority p<n> --title \"<first task>\" --description \"<what and why>\", then teamrig open web/lead: web's lead hands its sessions their parts and opens them.",
      ],
      stderr: [],
    });
    assert.deepEqual(JSON.parse((await kit.files.read(web)) ?? '')['team'], { id: 'web', parent: 'app' });
    assert.equal(await kit.files.read(POINTER), '{"team": "app"}');
    const who = await kit.run(['who'], { env: { TEAMRIG_TEAM: 'web' } });
    assert.deepEqual(who.stdout, ['lead web-lead (lead)', 'front web-front', 'back web-back']);
  });

  it('refuses a parent with no config, and a sub-team in a project tied to another tree', async () => {
    const kit = new CliHarness(TEAM);
    const orphan = await create(kit, ['team', 'create', 'web', '--sessions', 'front', '--parent', 'nope', '--project', SHOP]);
    assert.deepEqual(orphan.stdout, ['REFUSED parent team nope has no config; create it first with teamrig team create nope --sessions <id,id>']);
    await create(kit);
    const other = await create(kit, ['team', 'create', 'web', '--sessions', 'front', '--parent', 'app', '--project', SHOP]);
    assert.deepEqual(other.stdout, [`REFUSED ${SHOP} is already tied to team shop by ${SHOP_POINTER}; give another --project, or remove that pointer first`]);
    assert.equal(await kit.files.read(join(KIT, 'teams', 'web', 'config.json')), undefined);
  });

  it('refuses a project folder that is not there', async () => {
    const result = await create(new CliHarness(null, null), ['team', 'create', 'shop', '--sessions', 'api', '--project', 'nowhere'], {}, SHOP);
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED the project folder ${join(SHOP, 'nowhere')} does not exist`]]);
  });

  it('refuses a file that appears between the check and the write', async () => {
    const files = new PointerRace();
    const result = await new CliHarness(null, null).run(CREATE, { probe: FOLDERS, files });
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED ${SHOP_POINTER} appeared while the team was being set up; run the command again`]]);
    assert.equal(await files.read(SHOP_POINTER), '{"team": "other"}');
  });

  it('reads a bad command line as a usage error', async () => {
    const cases: [readonly string[], string][] = [
      [['team', 'create', 'Shop!', '--sessions', 'api'], 'team "Shop!" is not an id'],
      [['team', 'create', 'shop'], '--sessions is required'],
      [['team', 'create', 'shop', '--sessions', 'api,api'], '--sessions lists "api" twice'],
      [['team', 'create', '--sessions', 'api'], 'team create needs <team>'],
      [['team'], 'team create'],
    ];
    for (const [argv, message] of cases) {
      const result = await create(new CliHarness(null, null), argv);
      assert.equal(result.code, EXIT.usage, argv.join(' '));
      assert.ok(result.stderr[0]?.startsWith(message), result.stderr[0]);
    }
  });
});
