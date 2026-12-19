import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { APP, CliHarness, TEAM } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const WEEK = '2030-01-07';

/** Claude Code's status input with the week `usedPct` used. */
function status(usedPct: number): string {
  return JSON.stringify({
    session_id: '0123abcd-0000-4000-8000-0000000000aa',
    cwd: APP,
    workspace: { current_dir: APP },
    rate_limits: { seven_day: { used_percentage: usedPct, resets_at: Date.parse('2030-01-14T01:00:00Z') / 1000 } },
  });
}

async function plannedWeek(kit: CliHarness): Promise<void> {
  const tasks: [string, string, string][] = [
    ['Ship the CLI', 'p0', '40'],
    ['Write the guide', 'p1', '25'],
    ['Record the demo', 'p2', '20'],
  ];
  for (const [title, priority, size] of tasks) {
    const added = await kit.run(['add', '--title', title, '--description', 'what and why', '--priority', priority, '--week', WEEK, '--size', size, '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
  }
}

async function trimmed(kit: CliHarness): Promise<string> {
  const result = await kit.run(['trim', '--session', 'alpha']);
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  return result.stdout.join('\n');
}

describe('teamrig trim', () => {
  it('names the moves that bring the forecast under the target, lowest priority first, and keeps the p0', async () => {
    const kit = new CliHarness();
    await plannedWeek(kit);
    assert.equal((await kit.run(['statusline'], { stdin: status(30) })).code, EXIT.ok);
    const text = await trimmed(kit);
    assert.equal(
      text,
      [
        `week trim of ${WEEK} (budget.weekTrim ask), dry run: nothing moves`,
        'forecast: 115% of the weekly limit (used 30% + planned 85%)',
        'move 1 task(s) (20%) to next week (2030-01-14): forecast 95%',
        '  T3 p2 alpha 20% | Record the demo',
        'kept 1: p0 1',
      ].join('\n'),
    );
  });

  it('moves nothing within the target, and names the mode the config sets', async () => {
    const kit = new CliHarness({ ...TEAM, budget: { weekTrim: 'off' } });
    await plannedWeek(kit);
    await kit.run(['statusline'], { stdin: status(10) });
    const text = await trimmed(kit);
    assert.match(text, /^week trim of 2030-01-07 \(budget\.weekTrim off\), dry run: nothing moves\n/);
    assert.match(text, /within the week's target \(99\.5%\): nothing to move/);
  });

  it('says the forecast is unknown with no status-line reading', async () => {
    const kit = new CliHarness();
    await plannedWeek(kit);
    assert.match(await trimmed(kit), /forecast: unknown \(no status-line reading of the week yet\)$/);
  });

  it('writes nothing: the plan is the same after it', async () => {
    const kit = new CliHarness();
    await plannedWeek(kit);
    await kit.run(['statusline'], { stdin: status(30) });
    const before = (await kit.run(['plan', '--session', 'alpha'])).stdout.join('\n');
    await trimmed(kit);
    assert.equal((await kit.run(['plan', '--session', 'alpha'])).stdout.join('\n'), before);
  });

  it('refuses with no week plan tagged', async () => {
    const kit = new CliHarness();
    const result = await kit.run(['trim', '--session', 'alpha']);
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, ['REFUSED no week plan tagged yet: a trim reads the week in force']]);
  });
});
