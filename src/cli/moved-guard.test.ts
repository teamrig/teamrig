import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { TimeZone } from '../core/zone.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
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

  it('lets a team with no mark write', async () => {
    assert.equal((await new CliHarness().run(ADD)).code, EXIT.ok);
  });
});
