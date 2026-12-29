import { join } from 'node:path';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HOST_PANES_FILE } from '../../core/home.ts';
import { CLI_PID, CliHarness, CONFIG_PATH, KIT, TEAM, TEAM_HOME } from '../../testing/cli-harness.ts';
import { FakeSessionProcesses } from '../../testing/fake-session-processes.ts';

const RECORD = join(TEAM_HOME, 'state', HOST_PANES_FILE);
const SHOP_RECORD = join(KIT, 'teams', 'shop', 'state', HOST_PANES_FILE);
const PANE = { pane: { host: 'tiles', path: '/opt/tiles/host', pane: 'pane-7', at: 1_000 } };
const ATTEMPT = { attempt: { id: 'a1', host: 'tiles', path: '/opt/tiles/host', at: 1_000 } };

function record(sessions: Record<string, unknown>): string {
  return JSON.stringify({ version: 1, sessions });
}

/** A launcher of `session` whose starter ended, its command line naming `team` when given. */
function orphan(session: string, team: string | undefined): FakeSessionProcesses {
  const named = team === undefined ? '' : ` --team ${team}`;
  return new FakeSessionProcesses()
    .add({ pid: 10, parentPid: 1, name: 'bash', commandLine: 'bash' })
    .add({ pid: CLI_PID, parentPid: 10, name: 'node', commandLine: '/usr/bin/node /opt/main.js cleanup launchers' })
    .add({ pid: 40, parentPid: 11, name: 'node', commandLine: `/usr/bin/node /opt/main.js launch ${session}${named}` });
}

async function cleanup(kit: CliHarness, processes: FakeSessionProcesses): Promise<{ readonly code: number; readonly stdout: readonly string[]; readonly ended: readonly number[] }> {
  const { code, stdout } = await kit.run(['cleanup', 'launchers', '--yes'], { sessionProcesses: processes });
  return { code, stdout, ended: processes.ends.map((end) => end.pid) };
}

describe('teamrig cleanup launchers, for a session in a terminal host', () => {
  for (const [what, entry] of [
    ['a pane', PANE],
    ['an open whose end is not known', ATTEMPT],
  ] as const) {
    it(`leaves the launcher of a session with ${what} in a host running, --yes included, and names the host`, async () => {
      const kit = new CliHarness();
      await kit.files.write(RECORD, record({ alpha: entry }));
      assert.deepEqual(await cleanup(kit, orphan('alpha', 'app')), {
        code: 0,
        stdout: [
          'HOSTED pid 40 app/alpha, start unknown, starter 11 (gone): its starter has ended, but its pane is recorded in the terminal host tiles, so it is left running',
          '1 launcher(s), 0 orphaned, 1 left running',
        ],
        ended: [],
      });
    });
  }

  it("ends an orphaned launcher the team's record does not name, or only another team's does", async () => {
    const kit = new CliHarness();
    await kit.files.write(RECORD, record({ bravo: PANE }));
    await kit.files.write(SHOP_RECORD, record({ alpha: PANE }));
    assert.deepEqual((await cleanup(kit, orphan('alpha', 'app'))).ended, [40]);
  });

  it("goes by any team's record for a launcher that names no team", async () => {
    const kit = new CliHarness();
    await kit.files.write(SHOP_RECORD, record({ alpha: PANE }));
    const { stdout, ended } = await cleanup(kit, orphan('alpha', undefined));
    assert.deepEqual(ended, []);
    assert.match(stdout[0] ?? '', /^HOSTED pid 40 \?\/alpha, .* in the terminal host tiles,/);
    assert.deepEqual((await cleanup(kit, orphan('delta', undefined))).ended, [40]);
  });

  it('leaves a launcher running when a record that may name it cannot be read, and says so', async () => {
    const kit = new CliHarness();
    await kit.files.write(SHOP_RECORD, record({}));
    kit.files.denyRead(SHOP_RECORD);
    for (const team of ['shop', undefined]) {
      const { code, stdout, ended } = await cleanup(kit, orphan('alpha', team));
      assert.deepEqual([code, ended], [0, []]);
      assert.match(stdout[0] ?? '', /^KEPT pid 40 .*: its starter has ended, but whether a terminal host has its pane is not known \(.*host-panes\.json could not be read: .*\), so it is left running$/);
      assert.equal(stdout[1], '1 launcher(s), 0 orphaned, 1 left running');
    }
    assert.deepEqual((await cleanup(kit, orphan('alpha', 'app'))).ended, [40], "another team's launcher does not wait on it");
  });

  it('leaves a launcher running when its record is no record of host panes', async () => {
    const kit = new CliHarness();
    await kit.files.write(RECORD, '{"version":');
    assert.deepEqual((await cleanup(kit, orphan('alpha', 'app'))).ended, []);
  });

  it("reads the record in the state folder the team's config moves, and leaves the launcher when that config does not load", async () => {
    const moved = join('/', 'moved', 'state');
    const kit = new CliHarness({ ...TEAM, paths: { state: moved } });
    await kit.files.write(join(moved, HOST_PANES_FILE), record({ alpha: PANE }));
    assert.deepEqual((await cleanup(kit, orphan('alpha', 'app'))).ended, []);
    await kit.files.write(CONFIG_PATH, '{ broken');
    const { stdout, ended } = await cleanup(kit, orphan('alpha', 'app'));
    assert.deepEqual(ended, []);
    assert.match(stdout[0] ?? '', /^KEPT pid 40 .*\(the config of team app did not load, so where its record is kept is not known\)/);
  });

  it('leaves every orphaned launcher running when the teams cannot be listed', async () => {
    const kit = new CliHarness();
    const { files } = kit;
    files.list = async () => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    };
    const { stdout, ended } = await cleanup(kit, orphan('alpha', 'app'));
    assert.deepEqual(ended, []);
    assert.match(stdout[0] ?? '', /^KEPT pid 40 .*teams could not be listed: /);
  });

  it('names the host of a launcher that kept its starter, and counts none as left', async () => {
    const kit = new CliHarness();
    await kit.files.write(RECORD, record({ alpha: PANE }));
    const processes = new FakeSessionProcesses()
      .add({ pid: 10, parentPid: 1, name: 'tiles', commandLine: 'tiles' })
      .add({ pid: 20, parentPid: 10, name: 'node', commandLine: '/usr/bin/node /opt/main.js launch alpha --team app' });
    const { stdout } = await kit.run(['cleanup', 'launchers'], { sessionProcesses: processes });
    assert.deepEqual(stdout, ['LIVE pid 20 app/alpha, start unknown, starter 10 tiles, in the terminal host tiles', '1 launcher(s), 0 orphaned']);
  });
});
