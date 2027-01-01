import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BurstLog } from '../budget/burst-log.ts';
import type { Burst } from '../budget/burst-record.ts';
import { formatConfig } from '../config/load.ts';
import { CliHarness, TEAM_HOME } from '../testing/cli-harness.ts';
import { SUB_TEAMS, teamConfigOf, teamHomeOf, treeHarness } from '../testing/team-tree.ts';
import { WakeAsks } from '../wake/asks.ts';
import { EXIT } from './runtime.ts';

const MINUTE = 60_000;
const ASKS = join(TEAM_HOME, 'state', 'wake-asks');

/** A team with goal PROD, in a rush on it when `rushing`. */
async function team(rushing: boolean): Promise<CliHarness> {
  const kit = new CliHarness();
  const goal = await kit.run(['goal', 'add', 'PROD', '--title', 'Production', '--target', '2030-02-01', '--session', 'lead']);
  assert.equal(goal.code, EXIT.ok, goal.stderr.join('\n'));
  if (rushing) {
    const at = kit.clock.now() - MINUTE;
    const rush: Burst = { kind: 'rush', goal: 'PROD', sessions: ['lead', 'alpha', 'bravo'], helpers: 2, hires: 0, dailyPct: 5, stopPct: 99, endsAt: at + 240 * MINUTE, tasks: [], reason: 'ship PROD', by: 'lead', at };
    await new BurstLog(kit.files, join(TEAM_HOME, 'state', 'usage', 'bursts.jsonl')).append(rush);
  }
  return kit;
}

async function askTexts(kit: CliHarness, id: string): Promise<readonly string[]> {
  return (await new WakeAsks(kit.files, ASKS).read(id)).map((stored) => stored.ask?.text ?? 'damaged');
}

async function hand(kit: CliHarness, goals: readonly string[]): Promise<readonly string[]> {
  const added = await kit.run(['add', '--title', 'Ship the page', '--description', 'What: the work. Why: users wait. Done when: it ships.', '--priority', 'p2', '--owner', 'bravo', ...goals, '--session', 'alpha']);
  assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
  return added.stderr;
}

describe('runCli: routed goal work wakes its receiver at once in a rush (T2839)', () => {
  it('wakes the owner of goal work handed to it, and of no other work or outside a rush', async () => {
    const rushing = await team(true);
    assert.deepEqual(await hand(rushing, ['--goals', 'PROD']), ['NOTE bravo has an inbox line: T1 is yours (p2): Ship the page', 'NOTE bravo is woken at once for T1: rush on PROD']);
    assert.deepEqual(await askTexts(rushing, 'bravo'), ['T1 is yours (p2): Ship the page']);

    const other = await team(true);
    assert.deepEqual(await hand(other, []), ['NOTE bravo has an inbox line: T1 is yours (p2): Ship the page']);
    assert.deepEqual(await askTexts(other, 'bravo'), []);

    const calm = await team(false);
    assert.deepEqual(await hand(calm, ['--goals', 'PROD']), ['NOTE bravo has an inbox line: T1 is yours (p2): Ship the page']);
    assert.deepEqual(await askTexts(calm, 'bravo'), []);
  });

  it("from another team, wakes only for an asker inbox add --wake now lets wake the owner: a sibling team's lead, not its member", async () => {
    for (const [asker, wakes] of [['front', false], ['lead', true]] as const) {
      const kit = await treeHarness();
      const goal = await kit.run(['goal', 'add', 'PROD', '--title', 'Production', '--target', '2030-02-01', '--session', 'lead'], { env: { TEAMRIG_TEAM: 'ops' } });
      assert.equal(goal.code, EXIT.ok, goal.stderr.join('\n'));
      const at = kit.clock.now() - MINUTE;
      const rush: Burst = { kind: 'rush', goal: 'PROD', sessions: ['lead', 'run'], helpers: 0, hires: 0, dailyPct: 5, stopPct: 99, endsAt: at + 240 * MINUTE, tasks: [], reason: 'ship PROD', by: 'lead', at };
      await new BurstLog(kit.files, join(teamHomeOf('ops'), 'state', 'usage', 'bursts.jsonl')).append(rush);
      const argv = ['add', '--team', 'ops', '--owner', 'lead', '--title', 'Ship the page', '--description', 'What: the work. Why: users wait. Done when: it ships.', '--priority', 'p2', '--goals', 'PROD', '--session', asker];
      const added = await kit.run(argv, { env: { TEAMRIG_TEAM: 'web' } });
      assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
      assert.equal(added.stderr.includes('NOTE ops/lead is woken at once for T1: rush on PROD'), wakes, `${asker}: ${added.stderr.join(' | ')}`);
      const asks = await new WakeAsks(kit.files, join(teamHomeOf('ops'), 'state', 'wake-asks')).read('lead');
      assert.equal(asks.length, wakes ? 1 : 0, asker);
    }
  });

  it("wakes the parent team's lead, its child team's security reviewer too, only for a setter inbox add --wake now lets wake it: the child team's lead, not its member", async () => {
    for (const [setter, wakes] of [['front', false], ['lead', true]] as const) {
      const kit = await treeHarness();
      await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], roles: { lead: 'lead', securityReviewer: 'app/lead' } }));
      const web = { env: { TEAMRIG_TEAM: 'web' } };
      const goal = await kit.run(['goal', 'add', 'PROD', '--title', 'Production', '--target', '2030-02-01', '--session', 'lead'], web);
      assert.equal(goal.code, EXIT.ok, goal.stderr.join('\n'));
      const at = kit.clock.now() - MINUTE;
      const rush: Burst = { kind: 'rush', goal: 'PROD', sessions: ['lead', 'front'], helpers: 0, hires: 0, dailyPct: 5, stopPct: 99, endsAt: at + 240 * MINUTE, tasks: [], reason: 'ship PROD', by: 'lead', at };
      await new BurstLog(kit.files, join(teamHomeOf('web'), 'state', 'usage', 'bursts.jsonl')).append(rush);
      const added = await kit.run(['add', '--title', 'Ship the page', '--description', 'What: the work. Why: users wait. Done when: it ships.', '--priority', 'p2', '--goals', 'PROD', '--session', setter], web);
      assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
      const set = await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'approval:app/lead', '--note', 'branch t1, the page', '--session', setter], web);
      assert.equal(set.code, EXIT.ok, set.stderr.join('\n'));
      assert.equal(set.stderr.includes('NOTE app/lead is woken at once for T1: rush on PROD'), wakes, `${setter}: ${set.stderr.join(' | ')}`);
      const asks = await new WakeAsks(kit.files, join(teamHomeOf('app'), 'state', 'wake-asks')).read('lead');
      assert.equal(asks.length, wakes ? 1 : 0, setter);
    }
  });

  it('wakes the reviewer of a wait set on goal work, and only in a rush', async () => {
    for (const rushing of [true, false]) {
      const kit = await team(rushing);
      await kit.run(['add', '--title', 'Ship the CLI', '--description', 'What: the work. Why: users wait. Done when: it ships.', '--priority', 'p1', '--goals', 'PROD', '--session', 'alpha']);
      const set = await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'approval:lead', '--note', 'branch t1, the CLI fix', '--session', 'alpha']);
      assert.equal(set.code, EXIT.ok, set.stderr.join('\n'));
      assert.equal(set.stderr.includes('NOTE lead is woken at once for T1: rush on PROD'), rushing);
      assert.equal((await askTexts(kit, 'lead')).length, rushing ? 1 : 0);
    }
  });
});
