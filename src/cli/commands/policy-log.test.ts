import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { appendPolicyLog, type PolicyLogLine } from '../../model-range/policy-log.ts';
import { CliHarness, KIT, TEAM, type RunOptions } from '../../testing/cli-harness.ts';
import { ok } from '../../testing/hired-team.ts';
import { EXIT } from '../runtime.ts';
import { EMPTY_POLICY_LOG } from './policy-log.ts';

const AS_ALPHA: RunOptions = { env: { TEAMRIG_SESSION: 'alpha' } };
const LOG_FILE = join(KIT, 'policy-log.jsonl');

const TEAM_CHANGE: PolicyLogLine = {
  at: '2030-01-08T11:00:01.000Z',
  signed: true,
  scope: 'project',
  team: 'shop',
  after: { kind: 'lookup', effort: { highest: 'medium' } },
  reason: 'lookups need no more',
};
const OWN_CLEAR: PolicyLogLine = {
  at: '2030-01-09T23:30:00.000Z',
  signed: false,
  scope: 'user',
  team: 'app',
  before: { effort: { lowest: 'low' } },
  reason: 'back to the default',
};

async function loggedKit(config: ConstructorParameters<typeof CliHarness>[0], ...lines: readonly PolicyLogLine[]): Promise<CliHarness> {
  const kit = new CliHarness(config);
  for (const line of lines) await appendPolicyLog(kit.files, KIT, line);
  return kit;
}

describe('policy log: the changes of a model and effort range (T391)', () => {
  it('says so when no change is logged', async () => {
    assert.deepEqual(ok(await new CliHarness().run(['policy', 'log'], AS_ALPHA)).stdout, [EMPTY_POLICY_LOG]);
  });

  it("prints every team's changes and the person's own, oldest first, on the team's clock", async () => {
    const kit = await loggedKit({ ...TEAM, timeZone: 'Asia/Kolkata' }, TEAM_CHANGE, OWN_CLEAR);
    const { stdout } = ok(await kit.run(['policy', 'log'], AS_ALPHA));
    assert.equal(stdout.length, 2);
    assert.match(stdout[0] ?? '', /^2030-01-08 16:30 \S+ team shop's rule for lookup work: none -> effort \.\.medium; signed by the owner's key; reason: lookups need no more$/);
    assert.match(stdout[1] ?? '', /^2030-01-10 05:00 \S+ your own rule for every area and kind: effort low\.\. -> none; not signed; reason: back to the default$/);
  });

  it('shows a change policy set just wrote', async () => {
    const kit = new CliHarness(TEAM);
    ok(await kit.run(['policy', 'set', '--area', 'alpha', '--effort', '..high', '--effort-usual', 'high', '--reason', 'small work', '--yes'], { env: {} }));
    const { stdout } = ok(await kit.run(['policy', 'log'], AS_ALPHA));
    assert.match(stdout.join('\n'), /^\S+ \S+ UTC team app's rule for area alpha: none -> effort \.\.high, usual high; not signed; reason: small work$/);
  });

  it('names a line it cannot read in its place, and still shows the changes around it', async () => {
    const kit = await loggedKit(TEAM, TEAM_CHANGE);
    await kit.files.append(LOG_FILE, 'by hand\n');
    await appendPolicyLog(kit.files, KIT, OWN_CLEAR);
    const { stdout } = ok(await kit.run(['policy', 'log'], AS_ALPHA));
    assert.equal(stdout.length, 3);
    assert.equal(stdout[1], `WARN ${LOG_FILE} line 2 is no change policy set wrote: not JSON`);
    assert.match(stdout[2] ?? '', /your own rule/);
  });

  it('prints a hand-edited reason on its own one line, its control characters written out', async () => {
    const kit = await loggedKit(TEAM, { ...TEAM_CHANGE, reason: 'one\ntwo\x1b[2K' });
    const { stdout } = ok(await kit.run(['policy', 'log'], AS_ALPHA));
    assert.equal(stdout.length, 1);
    assert.ok(stdout[0]?.endsWith('reason: one\\ntwo\\x1b[2K'), stdout[0]);
  });

  it('refuses a positional', async () => {
    assert.equal((await new CliHarness().run(['policy', 'log', 'alpha'], AS_ALPHA)).code, EXIT.usage);
  });
});
