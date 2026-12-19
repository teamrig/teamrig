import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parseTrimRecord } from '../register/week-trim-record.ts';
import { APP, CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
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

const NEXT_WEEK = '2030-01-14';
const TRIMS = join(TEAM_HOME, 'state', 'week-trim');

/** The ids `list` shows tagged to `week`. */
async function idsOfWeek(kit: CliHarness, week: string): Promise<string[]> {
  const listed = await kit.run(['list', '--week', week, '--session', 'alpha']);
  assert.equal(listed.code, EXIT.ok, listed.stderr.join('\n'));
  return listed.stdout.join('\n').match(/\bT\d+\b/g) ?? [];
}

/** A planned week of 115% forecast: a trim moves T3 (p2, 20%) and keeps T1, the p0. */
async function overWeek(kit: CliHarness): Promise<void> {
  await plannedWeek(kit);
  assert.equal((await kit.run(['statusline'], { stdin: status(30) })).code, EXIT.ok);
}

/** The day `trim apply` wrote its record for, from its undo line. */
function dayOf(stdout: readonly string[]): string {
  const day = /undo: teamrig trim undo (\d{4}-\d{2}-\d{2}) --yes/.exec(stdout.join('\n'))?.[1];
  assert.ok(day !== undefined, stdout.join('\n'));
  return day;
}

describe('teamrig trim apply', () => {
  it('retags each move to next week and writes the day record first', async () => {
    const kit = new CliHarness();
    await overWeek(kit);
    const applied = await kit.run(['trim', 'apply', '--session', 'lead']);
    assert.equal(applied.code, EXIT.ok, applied.stderr.join('\n'));
    assert.deepEqual(applied.stdout.join('\n').split('\n').slice(0, 2), [`MOVED T3 to week ${NEXT_WEEK}`, `week trim of ${WEEK}: forecast 115% to 95%`]);
    assert.deepEqual(await idsOfWeek(kit, NEXT_WEEK), ['T3']);
    const day = dayOf(applied.stdout);
    const record = parseTrimRecord((await kit.files.read(join(TRIMS, `${day}.json`))) ?? '');
    assert.deepEqual(
      record?.runs.map((run) => [run.by, run.mode, run.forecastPct, run.afterPct, run.moves]),
      [['lead', 'apply', 115, 95, [{ id: 'T3', weekBefore: WEEK, weekAfter: NEXT_WEEK }]]],
    );
  });

  it('never moves a task --keep names', async () => {
    const kit = new CliHarness();
    await overWeek(kit);
    const applied = await kit.run(['trim', 'apply', '--keep', 'T3', '--session', 'lead']);
    assert.equal(applied.code, EXIT.ok, applied.stderr.join('\n'));
    assert.match(applied.stdout.join('\n'), /^MOVED T2 to week 2030-01-14$/m);
    assert.deepEqual(await idsOfWeek(kit, NEXT_WEEK), ['T2']);
  });

  it('refuses a session that does not lead the team, and writes nothing', async () => {
    const kit = new CliHarness();
    await overWeek(kit);
    const result = await kit.run(['trim', 'apply', '--session', 'alpha']);
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, ['REFUSED only the lead (app-lead) applies a week trim']]);
    assert.deepEqual(await idsOfWeek(kit, NEXT_WEEK), []);
    assert.deepEqual(await kit.files.list(TRIMS), []);
  });

  it('refuses with no forecast, and writes nothing', async () => {
    const kit = new CliHarness();
    await plannedWeek(kit);
    const result = await kit.run(['trim', 'apply', '--session', 'lead']);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.join('\n'), /no forecast, so nothing to apply/);
    assert.deepEqual(await kit.files.list(TRIMS), []);
  });

  it('refuses a day file that is no record rather than overwrite it', async () => {
    const kit = new CliHarness();
    await overWeek(kit);
    const first = await kit.run(['trim', 'apply', '--session', 'lead']);
    assert.equal(first.code, EXIT.ok, first.stderr.join('\n'));
    const day = dayOf(first.stdout);
    assert.equal((await kit.run(['trim', 'undo', '--yes', '--session', 'lead'])).code, EXIT.ok);
    await kit.files.write(join(TRIMS, `${day}.json`), 'not a record');
    const result = await kit.run(['trim', 'apply', '--session', 'lead']);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.join('\n'), /is no week trim record: fix or move it first/);
    assert.equal(await kit.files.read(join(TRIMS, `${day}.json`)), 'not a record');
  });
});

describe('teamrig trim undo', () => {
  async function appliedWeek(kit: CliHarness): Promise<string> {
    await overWeek(kit);
    const applied = await kit.run(['trim', 'apply', '--session', 'lead']);
    assert.equal(applied.code, EXIT.ok, applied.stderr.join('\n'));
    return dayOf(applied.stdout);
  }

  it('is a dry run without --yes: it names the restores and moves nothing', async () => {
    const kit = new CliHarness();
    const day = await appliedWeek(kit);
    const before = await kit.files.read(join(TRIMS, `${day}.json`));
    const result = await kit.run(['trim', 'undo', '--session', 'alpha']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [`undo of the week trim of ${day}, dry run: nothing moves (--yes to restore)\nRESTORE T3 to week ${WEEK}`]);
    assert.deepEqual(await idsOfWeek(kit, NEXT_WEEK), ['T3']);
    assert.equal(await kit.files.read(join(TRIMS, `${day}.json`)), before);
  });

  it('with --yes puts each moved task back and marks the run undone, so a second undo is refused', async () => {
    const kit = new CliHarness();
    const day = await appliedWeek(kit);
    const result = await kit.run(['trim', 'undo', day, '--yes', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [`RESTORED T3 to week ${WEEK}\nUNDONE week trim of ${day}`]);
    assert.deepEqual(await idsOfWeek(kit, NEXT_WEEK), []);
    const again = await kit.run(['trim', 'undo', '--yes', '--session', 'lead']);
    assert.deepEqual([again.code, again.stdout], [EXIT.refused, [`REFUSED every week trim of ${day} is undone already`]]);
  });

  it('skips a task replanned by hand since the trim, its new week standing', async () => {
    const kit = new CliHarness();
    await appliedWeek(kit);
    assert.equal((await kit.run(['update', 'T3', '--week', '2030-01-21', '--session', 'lead'])).code, EXIT.ok);
    const result = await kit.run(['trim', 'undo', '--yes', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stdout.join('\n'), /^SKIP T3: replanned since: week 2030-01-21, not 2030-01-14$/m);
    assert.deepEqual(await idsOfWeek(kit, '2030-01-21'), ['T3']);
  });

  it('refuses --yes from a session that does not lead the team', async () => {
    const kit = new CliHarness();
    await appliedWeek(kit);
    const result = await kit.run(['trim', 'undo', '--yes', '--session', 'alpha']);
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, ['REFUSED only the lead (app-lead) undoes a week trim']]);
    assert.deepEqual(await idsOfWeek(kit, NEXT_WEEK), ['T3']);
  });

  it('refuses with no trim applied, and a word that is no day', async () => {
    const kit = new CliHarness();
    await overWeek(kit);
    const none = await kit.run(['trim', 'undo', '--session', 'lead']);
    assert.deepEqual([none.code, none.stdout], [EXIT.refused, ['REFUSED no week trim applied yet: nothing to undo']]);
    const missing = await kit.run(['trim', 'undo', '2030-01-01', '--session', 'lead']);
    assert.deepEqual([missing.code, missing.stdout], [EXIT.refused, ['REFUSED no week trim applied on 2030-01-01: nothing to undo']]);
    const word = await kit.run(['trim', 'undo', 'yesterday', '--session', 'lead']);
    assert.equal(word.code, EXIT.usage);
  });
});
