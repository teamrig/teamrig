import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readStackCheckLog } from '../../security/stack-check.ts';
import { CliHarness, OVERSEEN_TEAM, TEAM_HOME } from '../../testing/cli-harness.ts';
import { ok } from '../../testing/hired-team.ts';
import { EXIT } from '../runtime.ts';

const LOG = join(TEAM_HOME, 'state', 'stack-checks.jsonl');

async function runsOf(kit: CliHarness) {
  return readStackCheckLog((await kit.files.read(LOG)) ?? '').runs;
}

describe('stack-check', () => {
  it('names the security reviewer as its holder and is due at once on a team that never ran it', async () => {
    const kit = new CliHarness(OVERSEEN_TEAM);
    assert.deepEqual(ok(await kit.run(['stack-check'])).stdout, ['stack check: every 30 day(s), run by app-alpha', 'last run: none recorded', 'next due 2030-01-08']);
  });

  it('records a run by its holder with the tasks its findings became, and moves the next due day on', async () => {
    const kit = new CliHarness(OVERSEEN_TEAM);
    const done = ok(await kit.run(['stack-check', '--done', '--findings', 'T3, T4,T3', '--note', 'runtime 24.1 out', '--session', 'alpha']));
    assert.deepEqual(done.stdout, ['recorded the stack check by app-alpha: findings T3, T4', 'next due 2030-02-07']);
    assert.deepEqual(await runsOf(kit), [{ by: 'alpha', at: Date.parse('2030-01-08T10:00:00Z'), findings: ['T3', 'T4'], note: 'runtime 24.1 out' }]);
    kit.clock.advance(86_400_000);
    assert.deepEqual(ok(await kit.run(['stack-check'])).stdout.slice(1), ['last run 2030-01-08 by app-alpha: findings T3, T4 (runtime 24.1 out)', 'next due 2030-02-07']);
  });

  it('lets the lead record a clean run, and refuses any other session', async () => {
    const kit = new CliHarness(OVERSEEN_TEAM);
    ok(await kit.run(['stack-check', '--done', '--findings', 'none', '--session', 'lead']));
    assert.deepEqual(await runsOf(kit), [{ by: 'lead', at: Date.parse('2030-01-08T10:00:00Z'), findings: [] }]);
    const refused = await kit.run(['stack-check', '--done', '--findings', 'none', '--session', 'bravo']);
    assert.equal(refused.code, EXIT.refused);
    assert.match([...refused.stdout, ...refused.stderr].join('\n'), /only the stack check's holder or the lead \(app-alpha, app-lead\) records a run/);
    assert.equal((await runsOf(kit)).length, 1);
  });

  it('falls to the lead on a team with no security reviewer', async () => {
    const kit = new CliHarness({ ...OVERSEEN_TEAM, roles: { lead: 'lead' } });
    assert.equal(ok(await kit.run(['stack-check'])).stdout[0], 'stack check: every 30 day(s), run by app-lead');
    assert.equal((await kit.run(['stack-check', '--done', '--findings', 'none', '--session', 'alpha'])).code, EXIT.refused);
  });

  it('says it is off while stackCheck.everyDays is 0', async () => {
    const kit = new CliHarness({ ...OVERSEEN_TEAM, stackCheck: { everyDays: 0 } });
    assert.deepEqual(ok(await kit.run(['stack-check'])).stdout, ['stack check: off (stackCheck.everyDays is 0)', 'last run: none recorded', 'next due: never while off']);
  });

  it('refuses findings or a note without --done, --done without findings, and anything but task ids', async () => {
    const kit = new CliHarness(OVERSEEN_TEAM);
    const cases: readonly (readonly [readonly string[], RegExp])[] = [
      [['--findings', 'T3'], /add --done/],
      [['--note', 'x'], /add --done/],
      [['--done'], /--done needs --findings/],
      [['--done', '--findings', 'T3,X9,'], /not: X9, \(empty\)/],
      [['--done', '--findings', 'none', '--note', ' '], /--note is empty/],
    ];
    for (const [flags, message] of cases) {
      const result = await kit.run(['stack-check', ...flags, '--session', 'alpha']);
      assert.equal(result.code, EXIT.usage, flags.join(' '));
      assert.match([...result.stdout, ...result.stderr].join('\n'), message);
    }
    assert.deepEqual(await runsOf(kit), []);
  });
});
