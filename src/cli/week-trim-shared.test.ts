import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatTeamWeek } from '../budget/team-week-summary.ts';
import { APP, CliHarness } from '../testing/cli-harness.ts';
import { teamHomeOf, treeHarness } from '../testing/team-tree.ts';
import { EXIT } from './runtime.ts';

const WEEK = '2030-01-07';
const WEB = { TEAMRIG_TEAM: 'web' };
/** The account every team's week summary is on. */
const ACCOUNT = 'acct';

function status(usedPct: number): string {
  return JSON.stringify({
    session_id: '0123abcd-0000-4000-8000-0000000000aa',
    cwd: APP,
    workspace: { current_dir: APP },
    rate_limits: { seven_day: { used_percentage: usedPct, resets_at: Date.parse('2030-01-14T01:00:00Z') / 1000 } },
  });
}

async function plan(kit: CliHarness, session: string, tasks: readonly (readonly [string, string, string])[], env: Record<string, string> = {}): Promise<void> {
  for (const [title, priority, size] of tasks) {
    const added = await kit.run(['add', '--title', title, '--description', 'what and why', '--priority', priority, '--week', WEEK, '--size', size, '--session', session], { env });
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
  }
}

/** Writes `team`'s week summary: its use so far and its share of the target. */
async function summary(kit: CliHarness, account: string, team: string, usedPct: number, sharePct: number): Promise<void> {
  const now = Date.parse('2030-01-08T10:00:00Z');
  const resetsAt = Date.parse('2030-01-14T01:00:00Z');
  const text = formatTeamWeek({ account, usedPct, plannedPct: sharePct, accountUsedPct: 30, resetsAt, start: resetsAt - 7 * 86_400_000, startPct: 0, at: now, limits: [] });
  await kit.files.write(join(teamHomeOf(team), 'state', 'usage', 'team.week.json'), text);
}

/**
 * A tree whose root `app` plans 85% (T1 p0 40%, T2 p1 25%, T3 p2 20%) on a use of 20%, against its share of 60%: 45%
 * over. Its child `web` plans 20% (T1 p2) on a use of 10%, 9.5% inside its share of 39.5%: the tree's need is 35.5%.
 * `ops` and `ui` plan no week.
 */
async function sharedTree(): Promise<CliHarness> {
  const kit = await treeHarness();
  await plan(kit, 'alpha', [
    ['Ship the CLI', 'p0', '40'],
    ['Write the guide', 'p1', '25'],
    ['Record the demo', 'p2', '20'],
  ]);
  await plan(kit, 'front', [['Polish the login page', 'p2', '20']], WEB);
  assert.equal((await kit.run(['statusline'], { stdin: status(30) })).code, EXIT.ok);
  await summary(kit, ACCOUNT, 'app', 20, 60);
  await summary(kit, ACCOUNT, 'web', 10, 39.5);
  return kit;
}

async function dryRun(kit: CliHarness, session: string, env: Record<string, string> = {}): Promise<string> {
  const result = await kit.run(['trim', '--session', session], { env });
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.join('\n');
}

describe('teamrig trim in a tree of teams', () => {
  it('moves only the own part of the tree’s need: the team over its share gives it all, less the room inside the others', async () => {
    const kit = await sharedTree();
    assert.equal(
      await dryRun(kit, 'alpha'),
      [
        `week trim of ${WEEK} (budget.weekTrim ask), dry run: nothing moves`,
        'team tree of app: its teams together are 35.5% over their shares',
        '  app: forecast 105% against its share 60% (over by 45%), its part 35.5%',
        '  ops: left out (no week plan tagged), moves nothing',
        '  web: forecast 30% against its share 39.5% (over by 0%), its part 0%',
        '  ui: left out (no week plan tagged), moves nothing',
        'app moves its part: 35.5%',
        'forecast: 115% of the weekly limit (used 30% + planned 85%)',
        'move 2 task(s) (45%) to next week (2030-01-14): forecast 70%',
        '  T3 p2 alpha 20% | Record the demo',
        '  T2 p1 alpha 25% | Write the guide',
        'kept 1: p0 1',
      ].join('\n'),
    );
  });

  it('moves nothing of a team inside its share while the others cover the need', async () => {
    const kit = await sharedTree();
    const text = await dryRun(kit, 'lead', WEB);
    assert.match(text, /\nweb moves its part: 0%\n/);
    assert.match(text, /: nothing to move/);
    assert.doesNotMatch(text, /^move /m);
  });

  it('trims the account’s whole need alone when no other team of the tree is counted', async () => {
    const kit = await sharedTree();
    await kit.files.write(join(teamHomeOf('web'), 'state', 'usage', 'team.week.json'), '');
    const text = await dryRun(kit, 'alpha');
    assert.doesNotMatch(text, /team tree/);
    assert.match(text, /move 1 task\(s\) \(20%\) to next week \(2030-01-14\): forecast 95%/);
  });
});
