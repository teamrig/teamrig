import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness, OVERSEEN_TEAM } from '../testing/cli-harness.ts';
import { ok } from '../testing/hired-team.ts';

const DUE_NOW =
  "DUTY STACK-CHECK-DUE (no run recorded yet) alpha: run the security skill's Monthly stack check, then record it (teamrig stack-check --done --findings <T<id>,...|none>)";

function dutiesOf(lines: readonly string[]): string[] {
  return lines.filter((line) => line.startsWith('DUT'));
}

describe('check on the stack check', () => {
  it('flags STACK-CHECK-DUE on the security reviewer of a team that never ran it, in its own start and in no other', async () => {
    const kit = new CliHarness(OVERSEEN_TEAM);
    assert.deepEqual(dutiesOf(ok(await kit.run(['check', '--all', '--session', 'lead'])).stdout), ['DUTIES 1 flag(s)', DUE_NOW]);
    assert.match(ok(await kit.run(['start', '--session', 'alpha'])).stdout.join('\n'), /DUTY STACK-CHECK-DUE .* alpha/);
    assert.doesNotMatch(ok(await kit.run(['start', '--session', 'bravo'])).stdout.join('\n'), /DUTY /);
  });

  it('clears once a run is recorded, until everyDays have passed since it', async () => {
    const kit = new CliHarness(OVERSEEN_TEAM);
    ok(await kit.run(['stack-check', '--done', '--findings', 'none', '--session', 'alpha']));
    assert.deepEqual(dutiesOf(ok(await kit.run(['check', '--all', '--session', 'lead'])).stdout), []);
    kit.clock.advance(29 * 86_400_000);
    assert.deepEqual(dutiesOf(ok(await kit.run(['check', '--all', '--session', 'lead'])).stdout), []);
    kit.clock.advance(86_400_000);
    assert.deepEqual(dutiesOf(ok(await kit.run(['check', '--all', '--session', 'lead'])).stdout), [
      'DUTIES 1 flag(s)',
      "DUTY STACK-CHECK-DUE (last run 2030-01-08, due 2030-02-07) alpha: run the security skill's Monthly stack check, then record it (teamrig stack-check --done --findings <T<id>,...|none>)",
    ]);
  });

  it('never flags while stackCheck.everyDays is 0', async () => {
    const kit = new CliHarness({ ...OVERSEEN_TEAM, stackCheck: { everyDays: 0 } });
    assert.deepEqual(dutiesOf(ok(await kit.run(['check', '--all', '--session', 'lead'])).stdout), []);
  });
});
