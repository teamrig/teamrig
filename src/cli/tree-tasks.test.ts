import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { CliHarness } from '../testing/cli-harness.ts';
import { rotateRegister } from '../testing/rotation.ts';
import { SUB_TEAMS, teamConfigOf, teamEventsOf, teamHomeOf, treeHarness } from '../testing/team-tree.ts';
import type { RetiredLookup } from '../register/waits.ts';
import { EXIT } from './runtime.ts';
import { KitTreeTasks } from './tree-tasks.ts';

/** Long after the harness's clock, so a rotation then retires every finished task. */
const LATER = new Date('2031-01-07T09:00:00.000Z');

/** The tree with app's T1 dropped, and retired from its register when `retired`. */
async function finishedInApp(retired: boolean): Promise<CliHarness> {
  const kit = await treeHarness();
  for (const argv of [
    ['add', '--title', 'Root task', '--description', 'what and why', '--priority', 'p2', '--session', 'lead'],
    ['set', 'T1', '--status', 'dropped', '--note', 'not needed', '--session', 'lead'],
  ]) {
    const result = await kit.run(argv);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
  }
  if (retired) {
    const { text } = await rotateRegister(kit.files, teamEventsOf('app'), { now: LATER });
    assert.match(text, /"tombstones":\[\{"id":"T1"/, 'the rotation retired T1');
  }
  return kit;
}

async function retiredThere(kit: CliHarness, team = 'web'): Promise<RetiredLookup> {
  const { retiredThere: lookup } = await new KitTreeTasks(kit.runtime(), team).read();
  assert.ok(lookup !== undefined, 'a read of the tree always says what retired');
  return lookup;
}

function writeTeam(kit: CliHarness, team: string, config: JsonRecord): Promise<void> {
  return kit.files.write(teamConfigOf(team), formatConfig(config));
}

describe("what retired from a tree's other registers (T5806)", () => {
  it('names a task retired from another register of the tree, and is whole when each was read', async () => {
    const lookup = await retiredThere(await finishedInApp(true));
    assert.deepEqual([lookup.whole, lookup.statusOf('T1'), lookup.statusOf('T2')], [true, 'dropped', undefined]);
  });

  it('names none while the other register still holds the task', async () => {
    const kit = await finishedInApp(false);
    const lookup = await retiredThere(kit);
    assert.deepEqual([lookup.whole, lookup.statusOf('T1')], [true, undefined]);
    assert.equal((await new KitTreeTasks(kit.runtime(), 'web').read()).get('T1')?.team, 'app');
  });

  it('is not whole while a team folder holds a config that cannot be read, and still names what it read', async () => {
    const kit = await finishedInApp(true);
    await kit.files.write(teamConfigOf('torn'), '{ not json');
    const lookup = await retiredThere(kit);
    assert.deepEqual([lookup.whole, lookup.statusOf('T1')], [false, 'dropped']);
  });

  it('stays whole beside a folder that holds no config, which is no team', async () => {
    const kit = await finishedInApp(true);
    await kit.files.write(join(teamHomeOf('bare'), 'state', 'notes.md'), 'a folder with no config');
    assert.equal((await retiredThere(kit)).whole, true);
  });

  it('is not whole when the root of the tree names a parent that has no config', async () => {
    const kit = await finishedInApp(true);
    await writeTeam(kit, 'web', { ...SUB_TEAMS['web'], team: { id: 'web', parent: 'gone' } });
    assert.deepEqual([(await retiredThere(kit, 'web')).whole, (await retiredThere(kit, 'ui')).whole], [false, false]);
  });

  it('is not whole in a tree whose root left another (T5469), for its tasks may name one that retired there before', async () => {
    const kit = await finishedInApp(true);
    await writeTeam(kit, 'web', { ...SUB_TEAMS['web'], team: { id: 'web', detached: { from: 'app', firstId: 9, away: [] } } });
    assert.deepEqual([(await retiredThere(kit, 'web')).whole, (await retiredThere(kit, 'ui')).whole], [false, false]);
    assert.equal((await retiredThere(kit, 'ops')).whole, true, 'the tree it left still reads each of its own');
  });
});

describe('teamrig check: UNKNOWN-TASK (T5806)', () => {
  it("flags a plan step on an id nobody held, and none on a task that retired from another team's register", async () => {
    const kit = await finishedInApp(true);
    const web = { env: { TEAMRIG_TEAM: 'web' } };
    for (const argv of [
      ['add', '--title', 'First step', '--description', 'what and why', '--priority', 'p2', '--session', 'lead'],
      ['add', '--title', 'Second step', '--description', 'what and why', '--priority', 'p2', '--session', 'lead'],
      ['update', 'T3', '--after', 'T2', '--session', 'lead'],
    ]) {
      const result = await kit.run(argv, web);
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    }
    // A write refuses an id nobody holds, so the row is one written before it did.
    const events = kit.files.get(teamEventsOf('web')) ?? '';
    assert.match(events, /"after":\["T2"\]/);
    await kit.files.write(teamEventsOf('web'), events.replace('"after":["T2"]', '"after":["T1","T50"]'));
    const checked = await kit.run(['check', '--all', '--session', 'lead'], web);
    assert.equal(checked.code, EXIT.ok);
    const flags = checked.stdout.filter((line) => line.includes('UNKNOWN-TASK'));
    assert.equal(flags.length, 1, checked.stdout.join('\n'));
    assert.match(flags[0] ?? '', /planned after T50: name the right task \(update T3 --after <ids>\)/);
  });
});
