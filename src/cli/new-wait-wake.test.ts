import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import type { CliHarness, CliResult, RunOptions } from '../testing/cli-harness.ts';
import { teamHomeOf, teamInboxOf, treeHarness } from '../testing/team-tree.ts';
import { WakeAsks } from '../wake/asks.ts';
import { WAIT_NOTE_CHARS } from './commands/register-team.ts';
import { EXIT } from './runtime.ts';

// #2994: a `set` that newly waits on another session's unfinished task tells that task's owner and wakes it, as
// `inbox add --wake now` does: a review handed back by a wait on the author's task sat 7.5 hours unread, since a wait
// on a task is news to its owner only once that task finishes.

const WEB: RunOptions = { env: { TEAMRIG_TEAM: 'web' } };
const VERDICT = 'CHANGES NEEDED: add the missing row';

async function ok(kit: CliHarness, argv: readonly string[], options: RunOptions = {}): Promise<CliResult> {
  const result = await kit.run(argv, options);
  assert.equal(result.code, EXIT.ok, [...argv, ...result.stdout, ...result.stderr].join('\n'));
  return result;
}

function asksOf(kit: CliHarness, team: string, session: string): Promise<number> {
  return new WakeAsks(kit.files, join(teamHomeOf(team), 'state', 'wake-asks')).read(session).then((asks) => asks.length);
}

/** The inbox lines of `session` of `team` that tell it of a wait on its task. */
function waitLinesOf(kit: CliHarness, team: string, session: string): string[] {
  return (kit.files.get(teamInboxOf(team, session)) ?? '').split('\n').filter((line) => line.includes('waiting on your'));
}

function task(title: string, owner: string, priority = 'p2'): string[] {
  return ['add', '--title', title, '--description', 'what and why', '--priority', priority, '--owner', owner, '--session', 'lead'];
}

function waitOn(id: string, target: string, session: string, note = VERDICT): string[] {
  return ['set', id, '--status', 'waiting', '--waits', `task:${target}`, '--note', note, '--session', session];
}

/** App's alpha writes T1, in progress; bravo reviews it in T2, in progress, `review` priority. */
async function reviewing(root: JsonRecord = {}, review = 'p2'): Promise<CliHarness> {
  const kit = await treeHarness(root);
  await ok(kit, task('Ship the page', 'alpha'));
  await ok(kit, ['set', 'T1', '--status', 'in-progress', '--session', 'alpha']);
  await ok(kit, task('Review the page', 'bravo', review));
  await ok(kit, ['set', 'T2', '--status', 'in-progress', '--session', 'bravo']);
  return kit;
}

describe("a new wait on another session's task tells and wakes its owner (#2994)", () => {
  it("a review set waiting on the author's task: one line saying so and one wake ask for the author", async () => {
    const kit = await reviewing();
    const result = await ok(kit, waitOn('T2', 'T1', 'bravo'));
    assert.equal(result.stdout.length, 1, 'the SET line stays the one stdout line');
    assert.match(result.stdout[0] ?? '', /^SET T2 waiting/);
    assert.deepEqual(waitLinesOf(kit, 'app', 'alpha'), [`- 2030-01-08 10:00 bravo: set T2 waiting on your T1: ${VERDICT}`]);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 1);
    assert.match(result.stderr.join('\n'), /^WAKES alpha if its tab is idle/m);
  });

  it('the same wait set again, its note alone changed, posts and wakes nothing more', async () => {
    const kit = await reviewing();
    await ok(kit, waitOn('T2', 'T1', 'bravo'));
    const again = await ok(kit, waitOn('T2', 'T1', 'bravo', 'still waiting on the row'));
    assert.doesNotMatch(again.stderr.join('\n'), /WAKES|waiting on your/);
    assert.equal(waitLinesOf(kit, 'app', 'alpha').length, 1);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 1);
  });

  it("a wait on the setter's own task posts and wakes nothing, and one on a finished task is refused, posting nothing", async () => {
    const kit = await reviewing();
    await ok(kit, task('Write the notes', 'bravo'));
    await ok(kit, waitOn('T2', 'T3', 'bravo'));
    assert.deepEqual([waitLinesOf(kit, 'app', 'bravo'), await asksOf(kit, 'app', 'bravo')], [[], 0]);

    await ok(kit, ['set', 'T1', '--status', 'dropped', '--note', 'not needed', '--session', 'alpha']);
    const finished = await kit.run(waitOn('T2', 'T1', 'bravo'));
    assert.equal(finished.code, EXIT.refused);
    assert.deepEqual([waitLinesOf(kit, 'app', 'alpha'), await asksOf(kit, 'app', 'alpha')], [[], 0]);
  });

  it('right-now work set waiting on the task gets the right-now wake alone: one ask, no second line', async () => {
    const kit = await reviewing({}, 'p0');
    const result = await ok(kit, waitOn('T2', 'T1', 'bravo'));
    assert.match(result.stderr.join('\n'), /^NOTE alpha gets a wake ask: T2 is a p0 waiting on it$/m);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 1);
    assert.deepEqual(waitLinesOf(kit, 'app', 'alpha'), []);
  });

  it("an owner on another team the setter may not wake gets the line alone, and the setter is told why", async () => {
    const kit = await reviewing();
    await ok(kit, task('Review the copy', 'front'), WEB);
    await ok(kit, ['set', 'T3', '--status', 'in-progress', '--session', 'front'], WEB);
    const result = await ok(kit, waitOn('T3', 'T1', 'front'), WEB);
    assert.deepEqual(waitLinesOf(kit, 'app', 'alpha'), [`- 2030-01-08 10:00 web/front: set web/T3 waiting on your T1: ${VERDICT}`]);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 0);
    assert.match(result.stderr.join('\n'), /^NOTE app\/alpha has the line with no wake: --wake now reaches another team only from a team lead/m);
  });

  it("an owner whose team turned wakes off gets the line alone, and the setter is told so", async () => {
    const kit = await reviewing({ wake: { enabled: false } });
    const result = await ok(kit, waitOn('T2', 'T1', 'bravo'));
    assert.equal(waitLinesOf(kit, 'app', 'alpha').length, 1);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 0);
    assert.match(result.stderr.join('\n'), /^WAKES no one: wake\.enabled is false on the team of alpha$/m);
  });

  it('a note over several lines reaches the owner as one line, with one wake ask', async () => {
    const kit = await reviewing();
    await ok(kit, waitOn('T2', 'T1', 'bravo', 'CHANGES NEEDED\n  see row 2\r\nthen re-run'));
    assert.deepEqual(waitLinesOf(kit, 'app', 'alpha'), ['- 2030-01-08 10:00 bravo: set T2 waiting on your T1: CHANGES NEEDED see row 2 then re-run']);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 1);
  });

  it('a long note is quoted cut to WAIT_NOTE_CHARS', async () => {
    const kit = await reviewing();
    await ok(kit, waitOn('T2', 'T1', 'bravo', 'x'.repeat(WAIT_NOTE_CHARS + 50)));
    const [line] = waitLinesOf(kit, 'app', 'alpha');
    const quoted = (line ?? '').split('waiting on your T1: ')[1] ?? '';
    assert.ok(quoted.length > 0 && quoted.length <= WAIT_NOTE_CHARS, quoted);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 1);
  });

  it("an owner the write already told, by raising its task to the review's priority, gets the wake alone: no second line", async () => {
    const kit = await reviewing({}, 'p1');
    await ok(kit, waitOn('T2', 'T1', 'bravo'));
    const inbox = kit.files.get(teamInboxOf('app', 'alpha')) ?? '';
    assert.match(inbox, /your T1 "Ship the page": Raised to p1: T2 \(bravo, p1\) waits on it\./);
    assert.deepEqual(waitLinesOf(kit, 'app', 'alpha'), []);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 1);
  });

  it("a task set verifying with a wait on another session's task tells and wakes that owner too", async () => {
    const kit = await reviewing();
    const set = ['set', 'T2', '--status', 'verifying', '--proof', 'the page loads once T1 ships', '--followups', 'none', '--waits', 'task:T1', '--note', 'proof after T1', '--session', 'bravo'];
    await ok(kit, set);
    assert.deepEqual(waitLinesOf(kit, 'app', 'alpha'), ['- 2030-01-08 10:00 bravo: set T2 waiting on your T1: proof after T1']);
    assert.equal(await asksOf(kit, 'app', 'alpha'), 1);
  });
});
