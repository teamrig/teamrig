import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { summaryFileOf } from '../../budget/usage-pool.ts';
import { WEEK_SUMMARY_FILE } from '../../budget/week-summary.ts';
import { formatConfig } from '../../config/load.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { INTERFACE_VERSION } from '../../interface/index.ts';
import { layoutPaths } from '../../register/layout.ts';
import { TEST_OWNER_CARD_FLAGS } from '../../testing/card.ts';
import { CliHarness, KIT, TEAM_HOME, type RunOptions } from '../../testing/cli-harness.ts';
import { HARNESS_POOL } from '../../testing/login-pool.ts';
import { normalisePath } from '../../testing/memory-files.ts';
import { problemsOf, rowsOf, served } from '../../testing/read-answers.ts';
import { rotateRegister } from '../../testing/rotation.ts';
import { SUB_TEAMS, teamConfigOf, teamEventsOf, teamHomeOf, treeHarness } from '../../testing/team-tree.ts';
import { WatchedFiles } from '../../testing/watched-files.ts';
import { EXIT } from '../runtime.ts';

const READ_PLAN = ['read', 'plan', '--json'] as const;
const DAY_MS = 86_400_000;
const AS_WEB: RunOptions = { env: { TEAMRIG_TEAM: 'web' } };
const AS_UI: RunOptions = { env: { TEAMRIG_TEAM: 'ui' } };
/** A title of the root team's task, which no plan of a team below may serve. */
const ROOT_TITLE = 'Rotate the signing key';

async function ok(kit: CliHarness, argv: readonly string[], options: RunOptions = {}): Promise<readonly string[]> {
  const result = await kit.run(argv, options);
  assert.equal(result.code, EXIT.ok, [...argv, ...result.stdout, ...result.stderr].join(' '));
  return result.stdout;
}

/** Adds a p2 task as the lead; `more` may name another priority. */
async function add(kit: CliHarness, title: string, owner: string, more: readonly string[] = [], options: RunOptions = {}): Promise<void> {
  const priority = more.includes('--priority') ? [] : ['--priority', 'p2'];
  await ok(kit, ['add', '--session', 'lead', '--title', title, '--description', 'what and why', '--owner', owner, ...priority, ...more], options);
}

function plannedOf(answer: JsonRecord): JsonRecord[] {
  return rowsOf(answer, 'tasks');
}

function idsOf(answer: JsonRecord): string[] {
  return plannedOf(answer).map((task) => String(task['id']));
}

function plannedTask(answer: JsonRecord, id: string): JsonRecord {
  const task = plannedOf(answer).find((candidate) => candidate['id'] === id);
  assert.ok(task !== undefined, `${id} is in the plan`);
  return task;
}

/** The ids `teamrig list` prints for a session, in its order. */
async function listed(kit: CliHarness, session: string): Promise<string[]> {
  return (await ok(kit, ['list', '--session', session])).flatMap((line) => /^(T\d+) /.exec(line)?.[1] ?? []);
}

/** App holds T1, its lead's; web holds T2, planned after it and owned by back. */
async function needingTheRoot(): Promise<CliHarness> {
  const kit = await treeHarness();
  await add(kit, ROOT_TITLE, 'lead');
  await add(kit, 'Sign the web build', 'back', ['--after', 'T1'], AS_WEB);
  return kit;
}

describe('teamrig read plan', () => {
  it('answers one JSON line with the envelope, when it was judged and the week in force', async () => {
    const kit = new CliHarness();
    await add(kit, 'Ship the gate', 'alpha');
    const answer = served(await kit.run(READ_PLAN));
    assert.deepEqual([answer['interface'], answer['document'], answer['problems'], answer['week'], answer['finished']], [INTERFACE_VERSION, 'plan', [], null, []]);
    assert.match(String(answer['revision']), /^[0-9a-f]{16}$/);
    assert.equal(answer['at'], new Date(kit.clock.now()).toISOString());
    assert.deepEqual(idsOf(answer), ['T1']);
    assert.deepEqual(
      [plannedTask(answer, 'T1')['ready'], plannedTask(answer, 'T1')['needs'], plannedTask(answer, 'T1')['neededBy'], plannedTask(answer, 'T1')['next']],
      [true, [], [], { kind: 'work', who: 'alpha', task: 'T1', behind: null }],
    );
  });

  it('serves the tasks in the order teamrig list prints them, and one session its own with --owner', async () => {
    const kit = new CliHarness();
    await add(kit, 'Ship the gate', 'alpha');
    await add(kit, 'Write the guide', 'bravo', ['--due', '2030-01-20']);
    await add(kit, 'Fix the hook', 'alpha', ['--priority', 'p0']);
    await add(kit, 'Sort the board', 'alpha', ['--due', '2030-01-12']);
    await add(kit, 'Trim the log', 'bravo', ['--priority', 'p1']);
    await ok(kit, ['set', 'T1', '--status', 'in-progress', '--session', 'alpha']);
    const every = idsOf(served(await kit.run(READ_PLAN)));
    assert.deepEqual([...every].sort(), ['T1', 'T2', 'T3', 'T4', 'T5']);
    for (const session of ['alpha', 'bravo']) {
      const own = idsOf(served(await kit.run([...READ_PLAN, '--owner', session])));
      assert.deepEqual(own, await listed(kit, session), `${session}'s plan is its list`);
      assert.deepEqual(own, every.filter((id) => own.includes(id)), `${session}'s tasks keep the team's order`);
    }
    assert.equal((await listed(kit, 'alpha')).length, 3);
  });

  it('names who else needs a task, and a finished task by its work class alone', async () => {
    const kit = new CliHarness();
    await add(kit, 'Ship the gate', 'alpha');
    await add(kit, 'Write the guide', 'bravo', ['--after', 'T1', '--due', '2030-01-20']);
    await add(kit, 'Drop the old flag', 'alpha');
    await ok(kit, ['set', 'T3', '--status', 'dropped', '--note', 'no longer wanted', '--session', 'alpha']);
    const result = await kit.run(READ_PLAN);
    const answer = served(result);
    assert.deepEqual(plannedTask(answer, 'T1')['neededBy'], [{ id: 'T2', owner: 'bravo', due: { due: '2030-01-20', at: '2030-01-20T23:59:59.999Z', from: null } }]);
    assert.deepEqual(plannedTask(answer, 'T1')['due'], { due: '2030-01-20', at: '2030-01-20T23:59:59.999Z', from: 'T2' });
    assert.deepEqual(answer['finished'], [{ id: 'T3', workClass: 'Improvements' }]);
    assert.deepEqual(idsOf(answer).includes('T3'), false);
    for (const title of ['Ship the gate', 'Write the guide', 'Drop the old flag']) {
      assert.equal(result.stdout.join('\n').includes(title), false, `no title is served: ${title}`);
    }
  });

  it("serves each session's cards on the owner as teamrig meet asks them, and one session's with --owner", async () => {
    const kit = new CliHarness();
    await add(kit, 'Pick the tier', 'alpha');
    await add(kit, 'Pick the region', 'alpha');
    await add(kit, 'Pick the name', 'bravo');
    await ok(kit, ['set', 'T1', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'the tier', ...TEST_OWNER_CARD_FLAGS, '--session', 'alpha']);
    await ok(kit, ['set', 'T2', '--status', 'waiting', '--waits', 'decision:owner,time:2030-01-09 12:00', '--note', 'the region', ...TEST_OWNER_CARD_FLAGS, '--session', 'alpha']);
    await ok(kit, ['set', 'T3', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'the name', ...TEST_OWNER_CARD_FLAGS, '--session', 'bravo']);
    const alpha = { session: 'alpha', due: ['T1'], later: [{ id: 'T2', until: '2030-01-09 12:00', at: '2030-01-09T12:00:00.000Z' }] };
    assert.deepEqual(served(await kit.run(READ_PLAN))['ownerCards'], [alpha, { session: 'bravo', due: ['T3'], later: [] }]);
    assert.deepEqual(served(await kit.run([...READ_PLAN, '--owner', 'alpha']))['ownerCards'], [alpha]);
  });

  it('names a need another team of the tree holds by its id, team, owner and status, and nothing else of it', async () => {
    const kit = await needingTheRoot();
    const result = await kit.run(READ_PLAN, AS_WEB);
    const waiting = plannedTask(served(result), 'T2');
    assert.deepEqual(waiting['needs'], [{ id: 'T1', team: 'app', owner: 'lead', status: 'open' }]);
    assert.deepEqual([waiting['ready'], waiting['next']], [false, { kind: 'elsewhere', who: 'lead', task: 'T2', team: 'app', need: 'T1' }]);
    assert.deepEqual(idsOf(served(result)), ['T2']);
    assert.equal(result.stdout.join('\n').includes(ROOT_TITLE), false);
  });

  it('keeps a plan step on a task of the tree the team left unready, where an id in no register reads retired (T5469)', async () => {
    const detachedWeb = async (away: readonly string[]): Promise<CliHarness> => {
      const kit = await needingTheRoot();
      await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], team: { id: 'web', detached: { from: 'app', firstId: 3, away } } }));
      await kit.files.write(teamEventsOf('app'), '');
      return kit;
    };
    const readyOf = async (kit: CliHarness): Promise<unknown> => plannedTask(served(await kit.run(READ_PLAN, AS_WEB)), 'T2')['ready'];
    assert.deepEqual([await readyOf(await detachedWeb(['T1'])), await readyOf(await detachedWeb([]))], [false, true]);
  });

  it('serves the plan of a team above with --team, and refuses a team below or beside', async () => {
    const kit = await needingTheRoot();
    const own = served(await kit.run(READ_PLAN));
    const fromBelow = served(await kit.run([...READ_PLAN, '--team', 'app'], AS_UI));
    assert.deepEqual([idsOf(fromBelow), plannedOf(fromBelow)], [['T1'], plannedOf(own)]);
    assert.deepEqual(await kit.run([...READ_PLAN, '--team', 'ui'], AS_WEB), {
      code: EXIT.refused,
      stdout: [],
      stderr: ['REFUSED read serves your own team (web) and the teams above it; --team ui names neither'],
    });
    assert.equal((await kit.run([...READ_PLAN, '--team', 'ops'], AS_UI)).code, EXIT.refused);
  });

  it('moves its revision when another register of the tree, a goals file or a metered spend moves', async () => {
    const kit = await needingTheRoot();
    const revision = async () => String(served(await kit.run(READ_PLAN, AS_WEB))['revision']);
    const first = await revision();
    assert.equal(await revision(), first, 'nothing moved');
    await ok(kit, ['set', 'T1', '--status', 'in-progress', '--session', 'lead']);
    const afterRegister = await revision();
    await ok(kit, ['goal', 'add', 'A1', '--title', 'A signed build', '--target', '2030-02-01', '--session', 'lead']);
    const afterGoal = await revision();
    await kit.files.write(join(teamHomeOf('web'), 'state', 'usage', 'back.json'), '{}\n');
    const afterSpend = await revision();
    assert.equal(new Set([first, afterRegister, afterGoal, afterSpend]).size, 4);
  });

  it('moves its revision by each file the week rate is read from: the usage of the account keeper, the snapshots, a rename', async () => {
    const kit = await needingTheRoot();
    const revision = async () => String(served(await kit.run(READ_PLAN, AS_WEB))['revision']);
    const first = await revision();
    await kit.files.write(join(TEAM_HOME, 'state', 'usage', 'meter-log.jsonl'), '{}\n');
    const afterKeeper = await revision();
    await kit.files.write(join(KIT, 'usage', 'live', 'tab.json'), '{}\n');
    const afterSnapshot = await revision();
    await ok(kit, ['rename', 'alpha', 'able', '--session', 'alpha']);
    const afterRename = await revision();
    assert.equal(new Set([first, afterKeeper, afterSnapshot, afterRename]).size, 4);
  });

  it('stamps the week summary alone where the snapshot folder keeps one, never each snapshot (T5755)', async () => {
    const kit = await needingTheRoot();
    const live = join(KIT, 'usage', 'live');
    const folded = join(live, 'one.json');
    const snapshots = [folded, join(live, 'two.json'), join(live, 'three.json')];
    for (const snapshot of snapshots) {
      await kit.files.write(snapshot, '{}\n');
    }
    await kit.files.write(join(live, WEEK_SUMMARY_FILE), '{"v":2,"reading":null,"followed_by":null}');
    const files = new WatchedFiles(kit.files);
    const revision = async () => String(served(await kit.run(READ_PLAN, { ...AS_WEB, files }))['revision']);
    const first = await revision();
    const reached = new Set(files.touched());
    assert.deepEqual(
      snapshots.filter((snapshot) => reached.has(normalisePath(snapshot))),
      [],
    );
    await kit.files.write(folded, '{"ts":"later"}\n');
    assert.equal(await revision(), first, 'a snapshot the summary already folded moves nothing the plan reads');
    await kit.files.write(join(live, WEEK_SUMMARY_FILE), '{"v":2,"reading":null,"followed_by":"2030-01-01T00:00:00.000Z"}');
    assert.notEqual(await revision(), first, 'the summary moves it');
  });

  it("stamps each login's week summary, and never a snapshot beside them (T7791)", async () => {
    const kit = await needingTheRoot();
    const live = join(KIT, 'usage', 'live');
    const snapshot = join(live, 'one.json');
    const own = join(live, summaryFileOf(WEEK_SUMMARY_FILE, HARNESS_POOL));
    const other = join(live, summaryFileOf(WEEK_SUMMARY_FILE, { ...HARNESS_POOL, login: '00000000000000aa' }));
    await kit.files.write(snapshot, '{}\n');
    await kit.files.write(own, '{"v":2,"reading":null,"followed_by":null}');
    const revision = async () => String(served(await kit.run(READ_PLAN, AS_WEB))['revision']);
    const first = await revision();
    await kit.files.write(snapshot, '{"ts":"later"}\n');
    assert.equal(await revision(), first, 'a snapshot beside a summary moves nothing');
    await kit.files.write(own, '{"v":2,"reading":null,"followed_by":"2030-01-01T00:00:00.000Z"}');
    const moved = await revision();
    assert.notEqual(moved, first, "the login's own summary moves it");
    await kit.files.write(other, '{"v":2,"reading":null,"followed_by":null}');
    assert.notEqual(await revision(), moved, 'a summary of one more login moves it');
  });

  it('serves the plan beside a team folder whose config cannot be read, and moves its revision when that config is written', async () => {
    const kit = await needingTheRoot();
    await kit.files.write(teamConfigOf('torn'), '{ not json');
    const torn = served(await kit.run(READ_PLAN, AS_WEB));
    assert.deepEqual([idsOf(torn), problemsOf(torn)], [['T2'], []]);
    await kit.files.write(teamConfigOf('torn'), '{ still not json, and longer');
    assert.notEqual(served(await kit.run(READ_PLAN, AS_WEB))['revision'], torn['revision']);
  });

  it('holds its revision as the clock runs, and says in validUntil when to ask again', async () => {
    const kit = new CliHarness();
    await add(kit, 'Ship the gate', 'alpha', ['--due', '2030-01-30']);
    const before = served(await kit.run(READ_PLAN));
    const turn = Date.parse(String(before['validUntil']));
    assert.ok(turn > kit.clock.now() && turn <= Date.parse('2030-01-30T23:59:59.999Z'), String(before['validUntil']));
    kit.clock.advance(turn - kit.clock.now() + 1);
    const after = served(await kit.run(READ_PLAN));
    assert.equal(after['revision'], before['revision']);
    assert.ok(after['validUntil'] === null || Date.parse(String(after['validUntil'])) > turn, String(after['validUntil']));
    assert.equal(after['at'], new Date(turn + 1).toISOString());
  });

  it('serves a null validUntil when no answer turns with the clock', async () => {
    const kit = new CliHarness();
    await add(kit, 'Ship the gate', 'alpha');
    await ok(kit, ['set', 'T1', '--status', 'in-progress', '--session', 'alpha']);
    assert.equal(served(await kit.run(READ_PLAN))['validUntil'], null);
    kit.clock.advance(400 * DAY_MS);
    assert.equal(served(await kit.run(READ_PLAN))['validUntil'], null);
  });

  it('serves no task and says why when a register of the tree lost an archive segment, by its own team\'s path', async () => {
    const kit = await needingTheRoot();
    const events = teamEventsOf('app');
    const layout = layoutPaths(events);
    await rotateRegister(kit.files, events, { now: new Date(kit.clock.now()) });
    await kit.files.remove(layout.snapshot);
    await kit.files.remove(layout.segment(1));
    const broken = served(await kit.run(READ_PLAN, AS_WEB));
    const segment = normalisePath(layout.segment(1)).slice(normalisePath(teamHomeOf('app')).length);
    assert.deepEqual([plannedOf(broken), broken['finished']], [[], []]);
    assert.deepEqual(problemsOf(broken), [`app${segment}: missing, so a register of the team tree cannot be read and the plan cannot be judged`]);
  });

  it('writes no file', async () => {
    const kit = await needingTheRoot();
    const files = new WatchedFiles(kit.files);
    served(await kit.run(READ_PLAN, { ...AS_WEB, files }));
    served(await kit.run([...READ_PLAN, '--unless', 'plan=0123456789abcdef'], { ...AS_WEB, files }));
    assert.deepEqual(files.written(), []);
  });

  it('answers unchanged to a reader holding the revision', async () => {
    const kit = new CliHarness();
    await add(kit, 'Ship the gate', 'alpha');
    const held = String(served(await kit.run(READ_PLAN))['revision']);
    assert.deepEqual(served(await kit.run([...READ_PLAN, '--unless', `plan=${held}`])), { interface: INTERFACE_VERSION, document: 'plan', revision: held, unchanged: true });
  });
});

describe('the plan document beside the others', () => {
  it('is served with them in one run, in the order asked', async () => {
    const kit = new CliHarness();
    await add(kit, 'Ship the gate', 'alpha');
    const result = await kit.run(['read', 'tasks', 'plan', '--json']);
    assert.deepEqual([result.code, result.stderr, result.stdout.map((line) => /"document":"(\w+)"/.exec(line)?.[1])], [EXIT.ok, [], ['tasks', 'plan']]);
    assert.equal(TEAM_HOME, teamHomeOf('app'));
  });
});
