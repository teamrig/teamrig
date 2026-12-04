import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { storeTaskSpend } from '../testing/budget-hold.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { treeHarness } from '../testing/team-tree.ts';
import { EXIT } from './runtime.ts';

const START = ['set', 'T2', '--status', 'in-progress', '--session', 'alpha'];
const HOLD = 'T2 is Improvements work and alpha holds Roadmap work that can move: T1; work that first [priorities.startHold], or, for a one-commit fix, start it with --one-commit';
const SPENT_HOLD = "T1 is Improvements work and Improvements has spent its share of the week [priorities.allocation]: it waits for the week's reset, or, for a one-commit fix, start it with --one-commit";
const START_T1 = ['set', 'T1', '--status', 'in-progress', '--session', 'alpha'];
const SPENT_CONTENDED_HOLD =
  "T1 is Improvements work and Improvements has spent its share of the week, and alpha holds work under its class's share that can move: T2 (Maintenance); work that first [priorities.allocationPolicy], or, for a one-commit fix, start it with --one-commit";
/** 1% of the week is 10M W, so Improvements' 15% is 150M W; the default policy, work-conserving. */
const LIMITED: JsonRecord = { ...TEAM, budget: { weeklyLimitW: 1_000_000_000 } };
/** The hold before #2769: a class past its share waits for the week's reset. */
const FIXED: JsonRecord = { ...LIMITED, priorities: { allocationPolicy: 'fixed' } };
const WARNED: JsonRecord = { ...LIMITED, priorities: { allocationPolicy: 'fixed', startHold: { mode: 'warn', maxInProgress: 3 } } };

/** The harness holding alpha's open T1, Improvements work, with `w` W stored on it this week. */
async function spentOn(kit: CliHarness, w = 150_000_000): Promise<CliHarness> {
  await kit.run(['add', '--title', 'Tidy the tooling', '--description', 'what and why', '--priority', 'p2', '--class', 'Improvements', '--session', 'alpha']);
  await storeTaskSpend(kit, 'alpha', 'T1', w);
  return kit;
}

/** The harness holding alpha's open T1, Roadmap work, and T2, Improvements work. */
async function ranked(kit: CliHarness): Promise<CliHarness> {
  await kit.run(['add', '--title', 'Ship the chart', '--description', 'what and why', '--priority', 'p2', '--class', 'Roadmap', '--session', 'alpha']);
  await kit.run(['add', '--title', 'Tidy the tooling', '--description', 'what and why', '--priority', 'p2', '--class', 'Improvements', '--session', 'alpha']);
  return kit;
}

/** The harness with bravo's Roadmap task `id` in progress, then waiting on alpha's T1. */
async function waitedOnBy(kit: CliHarness, id: string): Promise<CliHarness> {
  await kit.run(['add', '--title', 'Ship the review', '--description', 'what and why', '--priority', 'p2', '--class', 'Roadmap', '--session', 'bravo']);
  await kit.run(['set', id, '--status', 'in-progress', '--session', 'bravo']);
  const wait = await kit.run(['set', id, '--status', 'waiting', '--waits', 'task:T1', '--note', 'needs the tidy', '--session', 'bravo']);
  assert.equal(wait.code, EXIT.ok, wait.stdout.join('\n'));
  return kit;
}

describe('runCli: set and the WIP rule', () => {
  it('refuses a held start and warns of nothing, as the refusal says it all', async () => {
    const kit = await ranked(new CliHarness());
    const start = await kit.run(START);
    assert.deepEqual([start.code, start.stdout, start.stderr], [EXIT.refused, [`REFUSED ${HOLD}`], []]);
  });

  it('starts a held task with --one-commit, with no warning', async () => {
    const kit = await ranked(new CliHarness());
    const start = await kit.run([...START, '--one-commit']);
    assert.equal(start.code, EXIT.ok, start.stdout.join('\n'));
    assert.match(start.stdout[0] ?? '', /^SET T2 in-progress,/);
    assert.deepEqual(start.stderr, []);
  });

  it('keeps --one-commit on the start\'s line in the history, and on no other', async () => {
    const kit = await ranked(new CliHarness());
    await kit.run([...START, '--one-commit']);
    await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']);
    assert.match((await kit.run(['show', 'T2', '--session', 'alpha'])).stdout.join('\n'), /alpha status in-progress oneCommit=true$/m);
    assert.doesNotMatch((await kit.run(['show', 'T1', '--session', 'alpha'])).stdout.join('\n'), /oneCommit/);
  });

  it('refuses --one-commit with any status but in-progress', async () => {
    const kit = await ranked(new CliHarness());
    const dropped = await kit.run(['set', 'T2', '--status', 'dropped', '--note', 'not needed', '--one-commit', '--session', 'alpha']);
    assert.deepEqual([dropped.code, dropped.stdout], [EXIT.refused, ['REFUSED --one-commit goes only with --status in-progress']]);
  });

  it('starts a held task in warn mode, warning that it did', async () => {
    const kit = await ranked(new CliHarness({ ...TEAM, priorities: { startHold: { mode: 'warn', maxInProgress: 3 } } }));
    const start = await kit.run(START);
    assert.equal(start.code, EXIT.ok, start.stdout.join('\n'));
    assert.deepEqual(start.stderr, [`WARN ${HOLD}; started anyway, as priorities.startHold.mode is warn`]);
  });

  it('warns of nothing for near-term prep, read from the goal records, and of a lapsed marker as of any start (T2453)', async () => {
    const kit = await ranked(new CliHarness({ ...TEAM, priorities: { startHold: { mode: 'warn', maxInProgress: 3 } } }));
    await kit.run(['goal', 'add', 'A1', '--title', 'Ship the beta', '--target', '2030-02-01', '--session', 'lead']);
    await kit.run(['goal', 'rank', 'A1', '1', '--session', 'lead']);
    await kit.run(['goal', 'set', 'A1', '--slice', '1', '--note', 'slice 1 open', '--session', 'lead']);
    await kit.run(['update', 'T2', '--prepares', 'A1:3', '--session', 'lead']);
    assert.deepEqual((await kit.run(START)).stderr, [`WARN ${HOLD}; started anyway, as priorities.startHold.mode is warn`]);
    await kit.run(['set', 'T2', '--status', 'open', '--session', 'alpha']);
    await kit.run(['update', 'T2', '--prepares', 'A1:2', '--session', 'lead']);
    const start = await kit.run(START);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []], start.stdout.join('\n'));
  });

  it('takes --one-commit in warn mode with no warning, as nothing held the start', async () => {
    const kit = await ranked(new CliHarness({ ...TEAM, priorities: { startHold: { mode: 'warn', maxInProgress: 3 } } }));
    assert.deepEqual((await kit.run([...START, '--one-commit'])).stderr, []);
  });

  it('says nothing with the rule off', async () => {
    const kit = await ranked(new CliHarness({ ...TEAM, priorities: { startHold: { mode: 'off', maxInProgress: 3 } } }));
    const start = await kit.run(START);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []]);
  });

  it('reopens a finished task past a hold, in refuse and in warn mode, with no warning', async () => {
    for (const mode of ['refuse', 'warn'] as const) {
      const kit = new CliHarness({ ...TEAM, priorities: { startHold: { mode, maxInProgress: 3 } } });
      await kit.run(['add', '--title', 'Tidy the tooling', '--description', 'what and why', '--priority', 'p2', '--class', 'Improvements', '--session', 'alpha']);
      await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']);
      const closed = await kit.run(['set', 'T1', '--status', 'done', '--note', 'shipped', '--evidence', 'abc1234', '--skill', 'none', '--followups', 'none', '--session', 'alpha']);
      assert.equal(closed.code, EXIT.ok, closed.stdout.join('\n'));
      await kit.run(['add', '--title', 'Ship the chart', '--description', 'what and why', '--priority', 'p2', '--class', 'Roadmap', '--session', 'alpha']);
      const reopened = await kit.run(['set', 'T1', '--status', 'in-progress', '--note', 'it broke live', '--session', 'alpha']);
      assert.deepEqual([reopened.code, reopened.stderr], [EXIT.ok, []], reopened.stdout.join('\n'));
    }
  });

  it('counts Roadmap work planned after a task another team of the tree holds as unable to move', async () => {
    const kit = await treeHarness({ priorities: { startHold: { mode: 'warn', maxInProgress: 3 } } });
    await kit.run(['add', '--title', 'Build the feed', '--description', 'what and why', '--priority', 'p2', '--owner', 'front', '--session', 'lead'], { env: { TEAMRIG_TEAM: 'web' } });
    await kit.run(['add', '--title', 'Ship the chart', '--description', 'what and why', '--priority', 'p2', '--class', 'Roadmap', '--after', 'T1', '--session', 'alpha']);
    await kit.run(['add', '--title', 'Tidy the tooling', '--description', 'what and why', '--priority', 'p2', '--class', 'Improvements', '--session', 'alpha']);
    const start = await kit.run(['set', 'T3', '--status', 'in-progress', '--session', 'alpha']);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []]);
  });
});

describe('runCli: set and a class past its share of the week, under allocationPolicy fixed', () => {
  it('refuses a start of a spent class', async () => {
    const kit = await spentOn(new CliHarness(FIXED));
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stdout, start.stderr], [EXIT.refused, [`REFUSED ${SPENT_HOLD}`], []]);
  });

  it('starts a class short of its share', async () => {
    const kit = await spentOn(new CliHarness(FIXED), 149_000_000);
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []]);
  });

  it("starts a spent class's task another session's task waits on, as a waited-on answer is never held for budget (T6455)", async () => {
    const kit = await waitedOnBy(await spentOn(new CliHarness(FIXED)), 'T2');
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []], start.stdout.join('\n'));
  });

  it("starts a spent class's task a leader exempted, as exempted work is never held for budget (T7170)", async () => {
    const kit = await spentOn(new CliHarness(FIXED));
    const exempted = await kit.run(['update', 'T1', '--exempt', '--session', 'lead']);
    assert.equal(exempted.code, EXIT.ok, exempted.stdout.join('\n'));
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []], start.stdout.join('\n'));
  });

  it('starts a spent class with --one-commit', async () => {
    const kit = await spentOn(new CliHarness(FIXED));
    const start = await kit.run([...START_T1, '--one-commit']);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []]);
  });

  it('starts a spent class in warn mode, warning that it did', async () => {
    const kit = await spentOn(new CliHarness(WARNED));
    const start = await kit.run(START_T1);
    assert.equal(start.code, EXIT.ok, start.stdout.join('\n'));
    assert.deepEqual(start.stderr, [`WARN ${SPENT_HOLD}; started anyway, as priorities.startHold.mode is warn`]);
  });

  it('starts anything once the week has reset', async () => {
    const kit = await spentOn(new CliHarness(FIXED));
    kit.clock.advance(Date.parse('2030-01-14T02:00:00Z') - kit.clock.now());
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []]);
  });

  it('still starts the task when the usage store cannot be read, and says the share went unread', async () => {
    const kit = await spentOn(new CliHarness(FIXED));
    const files = new FaultyFiles(kit.files).fail('read', join(TEAM_HOME, 'state', 'usage', 'alpha.json'), systemError('EIO'));
    const start = await kit.run(START_T1, { files });
    assert.equal(start.code, EXIT.ok, start.stdout.join('\n'));
    assert.equal(start.stderr.length, 1);
    assert.match(start.stderr[0] ?? '', /^WARN the week's spend by class could not be read/);
  });

  it('reads no usage with the rule off', async () => {
    const kit = await spentOn(new CliHarness({ ...LIMITED, priorities: { allocationPolicy: 'fixed', startHold: { mode: 'off', maxInProgress: 3 } } }));
    const files = new FaultyFiles(kit.files).fail('read', join(TEAM_HOME, 'state', 'usage', 'alpha.json'), systemError('EIO'));
    const start = await kit.run(START_T1, { files });
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []]);
  });

  it('reads no usage for any status but in-progress', async () => {
    const kit = await spentOn(new CliHarness(FIXED));
    const files = new FaultyFiles(kit.files).fail('read', join(TEAM_HOME, 'state', 'usage', 'alpha.json'), systemError('EIO'));
    const dropped = await kit.run(['set', 'T1', '--status', 'dropped', '--note', 'not needed', '--session', 'alpha'], { files });
    assert.deepEqual(dropped.stderr, []);
  });
});

describe('runCli: set and a class past its share of the week, under allocationPolicy work-conserving (#2769)', () => {
  /** The harness with alpha's spent T1 and, when `contender`, alpha's open T2 of Maintenance, which has share left. */
  async function contended(kit: CliHarness, contender: boolean, owner = 'alpha'): Promise<CliHarness> {
    await spentOn(kit);
    if (contender) {
      await kit.run(['add', '--title', 'Fix the feed', '--description', 'what and why', '--priority', 'p2', '--class', 'Maintenance', '--owner', owner, '--session', 'lead']);
    }
    return kit;
  }

  it('starts a spent class while its owner has nothing under its share that can move, as on 11-29', async () => {
    const kit = await contended(new CliHarness(LIMITED), false);
    await kit.run(['add', '--title', 'Review the next change', '--description', 'what and why', '--priority', 'p2', '--class', 'Improvements', '--session', 'alpha']);
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []], start.stdout.join('\n'));
  });

  it('refuses it while its owner has Maintenance work under its share that can move, naming it', async () => {
    const kit = await contended(new CliHarness(LIMITED), true);
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stdout, start.stderr], [EXIT.refused, [`REFUSED ${SPENT_CONTENDED_HOLD}`], []]);
  });

  it("starts it under contention when another session's task waits on it, as a waited-on answer is never held for budget (T6455)", async () => {
    const kit = await waitedOnBy(await contended(new CliHarness(LIMITED), true), 'T3');
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []], start.stdout.join('\n'));
  });

  it("starts it beside another session's Maintenance work", async () => {
    const kit = await contended(new CliHarness(LIMITED), true, 'bravo');
    const start = await kit.run(START_T1);
    assert.deepEqual([start.code, start.stderr], [EXIT.ok, []], start.stdout.join('\n'));
  });

  it('starts it under contention with --one-commit, and warns in warn mode', async () => {
    const oneCommit = await (await contended(new CliHarness(LIMITED), true)).run([...START_T1, '--one-commit']);
    assert.deepEqual([oneCommit.code, oneCommit.stderr], [EXIT.ok, []], oneCommit.stdout.join('\n'));
    const warned = await (await contended(new CliHarness({ ...LIMITED, priorities: { startHold: { mode: 'warn', maxInProgress: 3 } } }), true)).run(START_T1);
    assert.deepEqual([warned.code, warned.stderr], [EXIT.ok, [`WARN ${SPENT_CONTENDED_HOLD}; started anyway, as priorities.startHold.mode is warn`]], warned.stdout.join('\n'));
  });
});
