import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatTeamWeek } from '../budget/team-week-summary.ts';
import type { JsonRecord } from '../core/guards.ts';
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
async function sharedTree(root: JsonRecord = {}): Promise<CliHarness> {
  const kit = await treeHarness(root);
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

/** The harness clock (10:00 UTC) falls in app's team day that starts 06:00 UTC. */
const DAY = '2030-01-08';
const DAY_START = { wake: { dayStartUtc: '06:00' } };

/**
 * {@link sharedTree} with web over its share too: it adds T5 (p1 30%), so it forecasts 60% against 39.5%, 20.5% over,
 * and its part is all of that; app's part is its 45%.
 */
async function overTree(root: JsonRecord = {}): Promise<CliHarness> {
  const kit = await sharedTree({ ...DAY_START, ...root });
  await plan(kit, 'front', [['Redo the signup', 'p1', '30']], WEB);
  return kit;
}

async function run(kit: CliHarness, args: readonly string[], env: Record<string, string> = {}): Promise<string> {
  const result = await kit.run([...args, '--session', 'lead'], { env });
  assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
  return result.stdout.join('\n');
}

async function weekOf(kit: CliHarness, id: string): Promise<string> {
  const shown = await run(kit, ['show', id]);
  return /, week (\d\d-\d\d),/.exec(shown)?.[1] ?? 'none';
}

describe('teamrig trim of a tree: the root asks, each sub-team moves its own part', () => {
  it('lists each sub-team’s part in the root’s dry run', async () => {
    const text = await dryRun(await overTree(), 'alpha');
    assert.match(text, /\nweb's part 20\.5%: move 2 task\(s\) to next week \(2030-01-14\)\n {2}T4 p2 front 20% \| Polish the login page\n {2}T5 p1 front 30% \| Redo the signup$/);
  });

  it('asks one card for the whole tree, each team’s moves under its name', async () => {
    const kit = await overTree();
    assert.match(await run(kit, ['trim', 'day']), /ASKED T6: move 4 task\(s\) to next week\?/);
    const card = await run(kit, ['show', 'T6']);
    assert.match(card, /app \(its part 45%\):\n {2}- T3 [^\n]*\n {2}- T2 [^\n]*\n {2}web \(its part 20\.5%\):\n {2}- T4 [^\n]*\n {2}- T5 /);
  });

  it('records the sub-team’s part on the answer, which that team’s day start moves once', async () => {
    const kit = await overTree();
    await run(kit, ['trim', 'day']);
    const applied = await run(kit, ['trim', 'apply', '--card', 'T6']);
    assert.match(applied, /CLOSED T6: answered: moved 2 task\(s\) [^\n]*, and 2 task\(s\) of sub-teams, moved by their own day start/);
    assert.equal(await weekOf(kit, 'T4'), '01-07');
    const day = await run(kit, ['trim', 'day'], WEB);
    assert.match(day, /\nMOVED T4 to week 2030-01-14\nMOVED T5 to week 2030-01-14\nWeek trim 2030-01-08 of app: applied this team's part, moved 2 task\(s\), skipped 0\./);
    assert.equal(await weekOf(kit, 'T5'), '01-14');
    assert.match(await run(kit, ['trim', 'day'], WEB), /\nno part of app's week trim to apply/);
    assert.match(await run(kit, ['trim', 'undo', DAY]), /the parts of web stand: each sub-team undoes its own with teamrig trim undo 2030-01-08/);
  });

  it('keeps the week of a task the sub-team’s lead raised to p0 since the card: the keep rules run again in its register', async () => {
    const kit = await overTree();
    await run(kit, ['trim', 'day']);
    await run(kit, ['trim', 'apply', '--card', 'T6']);
    await run(kit, ['update', 'T5', '--priority', 'p0'], WEB);
    const day = await run(kit, ['trim', 'day'], WEB);
    assert.match(day, /\nMOVED T4 to week 2030-01-14\nSKIP T5: kept: p0\n/);
    assert.equal(await weekOf(kit, 'T5'), '01-07');
  });

  it('skips a recorded move from a week that is no day, and still applies the rest of the part', async () => {
    const kit = await overTree();
    await run(kit, ['trim', 'day']);
    await run(kit, ['trim', 'apply', '--card', 'T6']);
    const path = join(teamHomeOf('app'), 'state', 'week-trim', `${DAY}.json`);
    const text = (await kit.files.read(path)) ?? '';
    const broken = text.replace(/("id": "T4",\s*"weekBefore": )"2030-01-07"/, '$1"soon"');
    assert.notEqual(broken, text);
    await kit.files.write(path, broken);
    const day = await run(kit, ['trim', 'day'], WEB);
    assert.match(day, /\nMOVED T5 to week 2030-01-14\nSKIP T4: wrong target: week 2030-01-14 is not the one after soon\n/);
    assert.equal(await weekOf(kit, 'T4'), '01-07');
  });

  it("keeps an owner-ordered task of an auto run's part in its week, and moves the rest", async () => {
    const kit = await overTree();
    const args = ['add', '--title', 'Add the owner’s page', '--description', 'what and why', '--priority', 'p2', '--week', WEEK, '--size', '20', '--source', 'owner', '--session', 'front'];
    const added = await kit.run(args, { env: WEB });
    assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
    await run(kit, ['trim', 'day']);
    await run(kit, ['trim', 'apply', '--card', 'T7']);
    // The root never puts such a task in an auto run's part, so the record is made wrong by hand.
    const path = join(teamHomeOf('app'), 'state', 'week-trim', `${DAY}.json`);
    const text = (await kit.files.read(path)) ?? '';
    const auto = text.replace(/("mode":\s*)"apply"/, '$1"auto"');
    assert.notEqual(auto, text);
    await kit.files.write(path, auto);
    const day = await run(kit, ['trim', 'day'], WEB);
    assert.match(day, /\nSKIP T6: owner-ordered: an auto run never moves it without the owner's answer/);
    assert.match(day, /\nMOVED T4 to week 2030-01-14\n/);
    assert.equal(await weekOf(kit, 'T6'), '01-07');
  });

  it('moves nothing of a sub-team before the root’s answer, and never asks a card of its own', async () => {
    const kit = await overTree();
    assert.equal(await run(kit, ['trim', 'day'], WEB), `week trim ${DAY} (budget.weekTrim ask)\nno part of app's week trim to apply`);
    await run(kit, ['trim', 'day']);
    await run(kit, ['trim', 'apply', '--card', 'T6']);
    assert.match(await run(kit, ['trim', 'day'], WEB), /applied this team's part, moved 2 task\(s\)/);
  });

  it('records the parts of the root’s auto run, so the root asks no card for them', async () => {
    const kit = await overTree({ budget: { weekTrim: 'auto' } });
    const root = await run(kit, ['trim', 'day']);
    assert.doesNotMatch(root, /ASKED/);
    assert.match(root, /MOVED T3 to week 2030-01-14\nMOVED T2 to week 2030-01-14/);
    assert.match(await run(kit, ['trim', 'day'], WEB), /applied this team's part, moved 2 task\(s\), skipped 0\./);
  });

  it('trims a sub-team by itself while the root’s budget.weekTrim is off', async () => {
    const kit = await overTree({ budget: { weekTrim: 'off' } });
    const day = await run(kit, ['trim', 'day'], WEB);
    assert.doesNotMatch(day, /no part of app/);
    assert.match(day, /ASKED T6: move 2 task\(s\) to next week\?/);
  });
});
