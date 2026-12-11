import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { TimeZone } from '../core/zone.ts';
import { APP, CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FakePathProbe, FakeProcesses } from '../testing/fake-processes.ts';
import { movedRefusal } from './moved-guard.ts';
import { EXIT } from './runtime.ts';

const MOVED = { to: 'office-pc', at: '2030-01-08T09:00:00.000Z' };
const ADD = ['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha'];
const ACTS = join(TEAM_HOME, 'state', 'acts.jsonl');

function movedKit(): CliHarness {
  return new CliHarness({ ...TEAM, team: { id: 'app', moved: MOVED } });
}

describe('a team moved to another machine', () => {
  it('refuses a write with the machine, the time on the team clock and the way to thaw it', async () => {
    const kit = movedKit();
    const added = await kit.run(ADD);
    assert.equal(added.code, EXIT.refused);
    assert.deepEqual(added.stdout, [`REFUSED ${movedRefusal('app', MOVED, TimeZone.resolve(undefined, 'UTC'))}`]);
    assert.match(added.stdout[0] ?? '', /moved to office-pc on 2030-01-08 09:00 UTC: .*teamrig team unmove app --yes$/);
  });

  it('writes nothing to the register and logs the refusal as an act', async () => {
    const kit = movedKit();
    await kit.run(ADD);
    assert.equal(kit.files.get(join(TEAM_HOME, 'state', 'events.jsonl')), undefined);
    const [act] = (kit.files.get(ACTS) ?? '').split('\n').filter((line) => line !== '');
    assert.match(act ?? '', /"outcome":"refused"/);
  });

  it('still answers a read and a dry run', async () => {
    const kit = movedKit();
    assert.equal((await kit.run(['list', '--session', 'alpha'])).code, EXIT.ok);
    assert.equal((await kit.run([...ADD, '--dry-run'])).code, EXIT.ok);
  });

  it('refuses a write that names the moved team with --team from another team', async () => {
    const kit = new CliHarness();
    await kit.files.write(join('/kit', 'teams', 'web', 'config.json'), JSON.stringify({ ...TEAM, team: { id: 'web', parent: 'app', moved: MOVED } }));
    const added = await kit.run([...ADD, '--team', 'web']);
    assert.equal(added.code, EXIT.refused);
    assert.match(added.stdout[0] ?? '', /^REFUSED team web moved to office-pc/);
  });

  it('leaves a config that does not load to the command, which refuses the write itself', async () => {
    const kit = new CliHarness();
    await kit.files.write(join(TEAM_HOME, 'config.json'), '{ not json');
    const added = await kit.run(ADD);
    assert.notEqual(added.code, EXIT.ok);
    assert.doesNotMatch(added.stdout.join('\n'), /moved to/);
    assert.equal(kit.files.get(join(TEAM_HOME, 'state', 'events.jsonl')), undefined);
  });

  it('leaves a --team that is no id to the command, which gives its usage error (T6844)', async () => {
    const started = await movedKit().run(['launch', 'alpha', '--team', 'App', '--project', APP], { processes: new FakeProcesses(), probe: new FakePathProbe({ folders: [APP] }) });
    assert.equal(started.code, EXIT.usage, started.stdout.join('\n'));
    assert.match(started.stderr[0] ?? '', /^--team "App" is not an id/);
  });

  it('lets a team with no mark write', async () => {
    assert.equal((await new CliHarness().run(ADD)).code, EXIT.ok);
  });

  for (const start of [['launch', '--no-prompt'], ['idle-open']] as const) {
    it(`refuses a ${start[0]} of one of its sessions and starts no tab (T6844)`, async () => {
      const processes = new FakeProcesses();
      const started = await movedKit().run([start[0], 'alpha', '--team', 'app', '--project', APP, ...start.slice(1)], { processes, probe: new FakePathProbe({ folders: [APP] }) });
      assert.equal(started.code, EXIT.refused, started.stderr.join('\n'));
      assert.match(started.stdout[0] ?? '', /^REFUSED team app moved to office-pc/);
      assert.deepEqual(processes.started, []);
    });
  }

  it('still closes one of its sessions (T6844)', async () => {
    const closed = await movedKit().run(['close', 'alpha', '--yes', '--session', 'lead']);
    assert.doesNotMatch(closed.stdout.join('\n'), /moved to/);
  });
});
