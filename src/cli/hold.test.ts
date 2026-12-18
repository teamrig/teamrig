import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CliHarness, TEAM, TEAM_HOME, type CliResult } from '../testing/cli-harness.ts';

const HOLDS = join(TEAM_HOME, 'state', 'holds.jsonl');

function ok(result: CliResult): readonly string[] {
  assert.equal(result.code, 0, [...result.stdout, ...result.stderr].join('\n'));
  return result.stdout;
}

function records(text: string | undefined): unknown[] {
  return (text ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line): unknown => JSON.parse(line));
}

describe('teamrig hold', () => {
  it("holds the lead's group by default until --until, logged, and --end ends it (T6838)", async () => {
    const kit = new CliHarness(TEAM);
    assert.deepEqual(ok(await kit.run(['hold', '--until', '12:00', '--reason', 'repo move', '--session', 'lead'])), [
      "HELD app-lead's group until 12:00 UTC: the idle pass neither wakes nor reopens its sessions for work, an urgent line still reopens one, and `teamrig hold app-lead --end` ends it sooner.",
    ]);
    assert.deepEqual(ok(await kit.run(['hold', '--end', '--reason', 'moved', '--session', 'lead'])), [
      "ENDED app-lead's group: its hold ended; the idle pass wakes and reopens its sessions for their work again.",
    ]);
    assert.deepEqual(records(kit.files.get(HOLDS)), [
      { v: 1, leader: 'lead', endsAt: '2030-01-08T12:00:00.000Z', reason: 'repo move', by: 'lead', at: '2030-01-08T10:00:00.000Z' },
      { v: 1, leader: 'lead', endsAt: '2030-01-08T10:00:00.000Z', reason: 'moved', by: 'lead', at: '2030-01-08T10:00:00.000Z' },
    ]);
  });

  it("lets a sub-lead hold its own group, and refuses a group above it or a session that leads none (T6838)", async () => {
    const kit = new CliHarness({ ...TEAM, leads: { alpha: ['bravo'] } });
    assert.match(ok(await kit.run(['hold', 'alpha', '--until', '11:00', '--reason', 'api freeze', '--session', 'alpha']))[0] ?? '', /^HELD app-alpha's group until 11:00 UTC/);
    const above = await kit.run(['hold', '--until', '11:00', '--reason', 'r', '--session', 'alpha']);
    assert.notEqual(above.code, 0);
    assert.deepEqual(above.stdout, ["REFUSED app-lead's group is held only by app-lead"]);
    const none = await kit.run(['hold', 'bravo', '--until', '11:00', '--reason', 'r', '--session', 'lead']);
    assert.deepEqual(none.stdout, ["REFUSED a hold covers a leader's group, and app-bravo leads none"]);
    assert.equal(records(kit.files.get(HOLDS)).length, 1);
  });

  it('refuses a hold with no end or a passed one, an --end with --until, and checks its flags (T6838)', async () => {
    const kit = new CliHarness(TEAM);
    const as = ['--session', 'lead'];
    assert.deepEqual((await kit.run(['hold', '--reason', 'r', ...as])).stdout, ['REFUSED a hold needs its end: --until <HH:MM|date>']);
    assert.match((await kit.run(['hold', '--until', '2030-01-07', '--reason', 'r', ...as])).stdout.join('\n'), /^REFUSED --until .* has passed$/);
    assert.deepEqual((await kit.run(['hold', '--end', '--until', '12:00', '--reason', 'r', ...as])).stdout, ['REFUSED --end ends the hold now and takes no --until']);
    assert.match((await kit.run(['hold', '--until', '12:00', ...as])).stderr.join('\n'), /--reason is required/);
    assert.match((await kit.run(['hold', '--until', '12:00', '--reason', ' ', ...as])).stderr.join('\n'), /--reason needs a reason/);
    assert.match((await kit.run(['hold', 'lead', 'alpha', '--until', '12:00', '--reason', 'r', ...as])).stderr.join('\n'), /unexpected "alpha"/);
    assert.equal(kit.files.get(HOLDS), undefined);
  });
});
