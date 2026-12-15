import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { policyLines } from '../../model-range/show.ts';
import type { PolicyRule } from '../../model-range/rules-read.ts';
import { CliHarness, KIT, TEAM, type RunOptions } from '../../testing/cli-harness.ts';
import { shippedModels } from '../../testing/shipped-models.ts';
import { EXIT } from '../runtime.ts';

const AS_ALPHA: RunOptions = { env: { TEAMRIG_SESSION: 'alpha' } };
const USER_FILE = join(KIT, 'policy.json');
const SESSIONS = ['lead', 'alpha', 'bravo'];

/** What the shipped host's run prints for these rules, so the spec holds on whichever host ships first. */
function expected(teamRules: readonly PolicyRule[], userRules: readonly PolicyRule[]): readonly string[] {
  return policyLines({ team: 'app', sessions: SESSIONS, teamRules, userRules, models: shippedModels() });
}

describe('policy: each session\'s model and effort band (T391)', () => {
  it("shows every session on teamrig's default when no rule is stored", async () => {
    const result = await new CliHarness().run(['policy'], AS_ALPHA);
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, expected([], [])]);
  });

  it("reads the team config's rules and the person's own file together", async () => {
    const teamRules: PolicyRule[] = [{ area: 'alpha', effort: { highest: 'high', usual: 'high' } }];
    const kit = new CliHarness({ ...TEAM, policy: { rules: teamRules } });
    await kit.files.write(USER_FILE, JSON.stringify({ rules: [{ effort: { lowest: 'low' } }] }));
    const result = await kit.run(['policy'], AS_ALPHA);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(result.stdout, expected(teamRules, [{ effort: { lowest: 'low' } }]));
    assert.match(result.stdout.find((line) => line.startsWith('alpha: ')) ?? '', /area alpha \(effort usual, effort highest\)/);
  });

  it('warns of what the person\'s file refuses first, and still shows the rules it kept', async () => {
    const kit = new CliHarness();
    await kit.files.write(USER_FILE, JSON.stringify({ rules: [{ effort: { lowest: 'low' } }], extra: true }));
    const result = await kit.run(['policy'], AS_ALPHA);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, [`WARN ${USER_FILE}: extra: is no policy file key; it holds only rules`, ...expected([], [{ effort: { lowest: 'low' } }])]);
  });

  it('refuses a positional', async () => {
    const result = await new CliHarness().run(['policy', 'alpha'], AS_ALPHA);
    assert.notEqual(result.code, EXIT.ok);
  });
});
