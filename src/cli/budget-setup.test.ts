import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { emptyWarnState } from '../budget/warn.ts';
import { WarnStore } from '../budget/warn-store.ts';
import { formatConfig } from '../config/load.ts';
import { WakeAsks } from '../wake/asks.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { readOwnerActs } from '../owner-acts/log.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { APP, CliHarness, CONFIG_PATH, TEAM, TEAM_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { CONFIG_LOCK_PATH, configChangedMeanwhile, hired } from '../testing/config-race.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { NO_SESSION_HOST } from '../testing/host.ts';
import { budgetSetupAct, OFF_NOTE } from './commands/budget-setup.ts';
import { EXIT } from './runtime.ts';

const BACKUP = join(TEAM_HOME, 'backups', 'config.budget.json');
/** The owner's policy of the design: ask the lead, ask before helpers at night. */
const POLICY = ['--over', 'ask-lead', '--escalate', 'session-and-fleet', '--quiet', '22:00-06:00', '--quiet-action', 'ask'];

function setup(kit: CliHarness, ...argv: string[]): Promise<CliResult> {
  return kit.run(['budget', 'setup', '--session', 'lead', ...argv]);
}

const noReadingNote = (line: string): boolean => line.startsWith('NOTE no status line reading yet');

function budgetIn(kit: CliHarness): unknown {
  const text = kit.files.get(CONFIG_PATH);
  const config: unknown = text === undefined ? undefined : JSON.parse(text);
  return isRecord(config) ? config['budget'] : undefined;
}

/** Claude Code's status input for a session in the project, so a status line reading exists. */
function status(): string {
  return JSON.stringify({
    session_id: '0123abcd-0000-4000-8000-0000000000aa',
    cwd: APP,
    workspace: { current_dir: APP },
    rate_limits: { seven_day: { used_percentage: 30, resets_at: Date.parse('2030-01-14T01:00:00Z') / 1000 } },
  });
}

describe('budget setup', () => {
  it('previews the change and writes nothing without --yes', async () => {
    const kit = new CliHarness();
    const result = await setup(kit, '--over', 'ask-lead');
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^PREVIEW .*config\.json: 2 to change, 2 unchanged; nothing written \(add --yes to write\)$/);
    assert.deepEqual(result.stdout.slice(1, 5), [
      '  CHANGE budget.enabled: off (not set) -> on',
      '  CHANGE budget.overAction: warn (not set) -> ask-lead',
      '  KEEP budget.escalate: session-and-fleet (not set)',
      '  KEEP budget.quietHours: none (not set)',
    ]);
    assert.equal(kit.files.get(CONFIG_PATH), formatConfig(TEAM));
    assert.equal(kit.files.get(BACKUP), undefined);
  });

  it('writes the policy with --yes, keeping the old file first', async () => {
    const kit = new CliHarness();
    const result = await setup(kit, ...POLICY, '--yes');
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^WROTE .*config\.json: 4 to change, 0 unchanged; the old file is at .*config\.budget\.json$/);
    assert.ok(result.stdout.includes('  CHANGE budget.quietHours: none (not set) -> 22:00-06:00 UTC, ask'));
    assert.deepEqual(budgetIn(kit), {
      enabled: true,
      overAction: 'ask-lead',
      escalate: 'session-and-fleet',
      quietHours: { startUtc: '22:00', endUtc: '06:00', action: 'ask' },
    });
    assert.equal(kit.files.get(BACKUP), formatConfig(TEAM));
    const read = await kit.run(['config', 'validate']);
    assert.equal(read.code, EXIT.ok, read.stdout.join('\n'));
  });

  it('writes nothing when the budget already reads that way', async () => {
    const kit = new CliHarness();
    await setup(kit, ...POLICY, '--yes');
    const written = kit.files.get(CONFIG_PATH);
    const again = await setup(kit, ...POLICY, '--yes');
    assert.equal(again.code, EXIT.ok);
    assert.match(again.stdout[0] ?? '', /^UNCHANGED .*: the budget already reads this way$/);
    assert.equal(kit.files.get(CONFIG_PATH), written);
  });

  describe('a release (T2801)', () => {
    const HOLDING: JsonRecord = { ...TEAM, budget: { enabled: true, overAction: 'ask-lead' } };
    async function heldAlpha(): Promise<CliHarness> {
      const kit = new CliHarness(HOLDING);
      await new WarnStore(kit.files, join(TEAM_HOME, 'state', 'usage', 'warn')).write('alpha', { ...emptyWarnState('2030-01-08'), held: true });
      return kit;
    }
    const asksOf = (kit: CliHarness, id: string): Promise<readonly unknown[]> => new WakeAsks(kit.files, join(TEAM_HOME, 'state', 'wake-asks')).read(id);

    it('wakes the held sessions when the budget turns warn only, the others not', async () => {
      const kit = await heldAlpha();
      const result = await setup(kit, '--over', 'warn', '--yes');
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.includes('WOKE app-alpha: held past the daily budget, now free'), result.stdout.join('\n'));
      assert.match(kit.files.get(join(TEAM_HOME, 'state', 'inbox', 'alpha.md')) ?? '', /Budget: lead set the team budget to warn only, so your budget hold is over/);
      assert.equal((await asksOf(kit, 'alpha')).length, 1);
      assert.deepEqual(await asksOf(kit, 'bravo'), []);
    });

    it('wakes the held sessions when the budget turns off', async () => {
      const kit = await heldAlpha();
      const result = await setup(kit, '--off', '--yes');
      assert.match(kit.files.get(join(TEAM_HOME, 'state', 'inbox', 'alpha.md')) ?? '', /lead turned the team budget off/);
      assert.ok(result.stdout.includes('WOKE app-alpha: held past the daily budget, now free'), result.stdout.join('\n'));
    });

    it('wakes nobody on a preview, or a change that still holds', async () => {
      const kit = await heldAlpha();
      const preview = await setup(kit, '--over', 'warn');
      assert.ok(!preview.stdout.some((line) => line.startsWith('WOKE')), preview.stdout.join('\n'));
      const holding = await setup(kit, '--over', 'ask', '--yes');
      assert.ok(!holding.stdout.some((line) => line.startsWith('WOKE')), holding.stdout.join('\n'));
      assert.deepEqual(await asksOf(kit, 'alpha'), []);
    });
  });

  it('turns the budget off with --off and keeps its policy', async () => {
    const kit = new CliHarness({ ...TEAM, budget: { enabled: true, overAction: 'ask' } });
    const result = await setup(kit, '--off', '--yes');
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.deepEqual(budgetIn(kit), { enabled: false, overAction: 'ask' });
    assert.ok(!result.stdout.some(noReadingNote));
  });

  it('notes when no status line reading or weekly limit tells the budget the week\'s use', async () => {
    const silent = await setup(new CliHarness(), '--yes');
    assert.ok(silent.stdout.some(noReadingNote));
    const limited = await setup(new CliHarness({ ...TEAM, budget: { weeklyLimitW: 1_000_000 } }), '--yes');
    assert.ok(!limited.stdout.some(noReadingNote));
    const kit = new CliHarness();
    const saved = await kit.run(['statusline'], { stdin: status() });
    assert.equal(saved.code, EXIT.ok, saved.stderr.join('\n'));
    const read = await setup(kit, '--yes');
    assert.ok(!read.stdout.some(noReadingNote), read.stdout.join('\n'));
  });

  it("says on a write that no owner key is enrolled, so the lead's session wrote it, and not on a preview (T7422)", async () => {
    const kit = new CliHarness();
    const preview = await setup(kit, '--over', 'ask');
    assert.ok(!preview.stdout.includes(OFF_NOTE), preview.stdout.join('\n'));
    const wrote = await setup(kit, '--over', 'ask', '--yes');
    assert.equal(wrote.code, EXIT.ok, wrote.stdout.join('\n'));
    assert.ok(wrote.stdout.includes(OFF_NOTE), wrote.stdout.join('\n'));
  });

  it('is the lead\'s only', async () => {
    const kit = new CliHarness();
    const result = await kit.run(['budget', 'setup', '--session', 'alpha', '--yes']);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.join('\n'), /only the lead \(app-lead\) sets the team's budget/);
    assert.equal(kit.files.get(CONFIG_PATH), formatConfig(TEAM));
  });

  it('refuses flags it cannot read, writing nothing', async () => {
    const cases: readonly (readonly string[])[] = [
      // The team's daily budget is the pace, recomputed at every reading: no flag sets a fixed one.
      ['--daily', 'pace'],
      ['--max-daily', '12'],
      ['--over', 'pause'],
      ['--escalate', 'fleet'],
      ['--quiet', '2200-0600'],
      ['--quiet', '22:00-06:00'],
      ['--quiet-action', 'ask'],
      ['--quiet', 'off', '--quiet-action', 'ask'],
      ['extra'],
    ];
    for (const argv of cases) {
      const kit = new CliHarness();
      const result = await setup(kit, ...argv, '--yes');
      assert.equal(result.code, EXIT.usage, `${argv.join(' ')}: ${result.stdout.join('\n')}`);
      assert.equal(kit.files.get(CONFIG_PATH), formatConfig(TEAM));
    }
  });

  it('refuses a value the config parser rejects, writing nothing', async () => {
    const kit = new CliHarness();
    const result = await setup(kit, '--quiet', '25:00-06:00', '--quiet-action', 'ask', '--yes');
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.join('\n'), /nothing written: budget\.quietHours\.startUtc/);
    assert.equal(kit.files.get(CONFIG_PATH), formatConfig(TEAM));
  });

  it('keeps the rest of the file as it was, its config version included', async () => {
    const config: JsonRecord = { ...TEAM, configVersion: 1, budget: { weeklyLimitW: 1_000_000 } };
    const kit = new CliHarness(config);
    const result = await setup(kit, '--over', 'ask', '--yes');
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    const text = kit.files.get(CONFIG_PATH);
    assert.deepEqual(text === undefined ? undefined : JSON.parse(text), { ...config, budget: { weeklyLimitW: 1_000_000, enabled: true, overAction: 'ask' } });
  });

  it('keeps a session hired while it waited for the config lock', async () => {
    const kit = new CliHarness();
    const sleep = await configChangedMeanwhile(kit, hired('dave'));
    const result = await kit.run(['budget', 'setup', '--session', 'lead', '--over', 'ask', '--yes'], { sleep });
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    const text = kit.files.get(CONFIG_PATH);
    const config: unknown = text === undefined ? undefined : JSON.parse(text);
    assert.deepEqual(isRecord(config) ? config['sessions'] : undefined, ['lead', 'alpha', 'bravo', 'dave']);
    assert.deepEqual(budgetIn(kit), { enabled: true, overAction: 'ask' });
    assert.equal(kit.files.get(CONFIG_LOCK_PATH), undefined);
  });
});

/** A team whose owner enrolled a key with the fake adapter, the world answering its prompts; a person's run by default. */
async function provedTeam(world: OwnerProofWorld, budget: JsonRecord = {}, adapter: OwnerProofAdapter = fakeOwnerProof(world)): Promise<{ kit: CliHarness; options: RunOptions }> {
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const kit = new CliHarness({ ...TEAM, budget, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  return { kit, options: { env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

function ownerSetup(kit: CliHarness, options: RunOptions, ...argv: string[]): Promise<CliResult> {
  return kit.run(['budget', 'setup', ...argv], options);
}

describe("budget setup with the owner proof on: the owner's key signs it, as config set of a budget key (T7422)", () => {
  it("writes the policy after one gesture of the owner's key, showing the act signed on stderr, with no session named", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const result = await ownerSetup(kit, options, ...POLICY, '--yes');
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^WROTE .*config\.json: 4 to change, 0 unchanged, signed by the owner's key; the old file is at .*config\.budget\.json$/);
    assert.equal(world.prompts.length, 1);
    assert.ok(
      result.stderr.includes("the owner's key is asked to sign: teamrig budget setup --over ask-lead --escalate session-and-fleet --quiet 22:00-06:00 --quiet-action ask"),
      result.stderr.join('\n'),
    );
    assert.ok(!result.stdout.includes(OFF_NOTE));
    const acts = readOwnerActs(kit.files.get(join(TEAM_HOME, 'state', 'owner-acts.jsonl')) ?? '');
    assert.deepEqual(
      acts.map((entry) => (entry.kind === 'act' ? entry.line.act.join(' ') : entry.why)),
      ['budget setup --over ask-lead --escalate session-and-fleet --quiet 22:00-06:00 --quiet-action ask'],
      'the signed act is kept for a later reader (T7521)',
    );
    assert.deepEqual(budgetIn(kit), { enabled: true, overAction: 'ask-lead', escalate: 'session-and-fleet', quietHours: { startUtc: '22:00', endUtc: '06:00', action: 'ask' } });
  });

  it('previews without --yes in any run, an agent run included, asking no gesture and writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const before = kit.files.get(CONFIG_PATH);
    const preview = await ownerSetup(kit, { ...options, env: { CLAUDECODE: '1' } }, '--over', 'ask');
    assert.equal(preview.code, EXIT.ok, preview.stdout.join('\n'));
    assert.match(preview.stdout[0] ?? '', /^PREVIEW .*config\.json: 2 to change, 2 unchanged; nothing written \(add --yes: the owner's key signs it\)$/);
    assert.ok(preview.stdout.includes('  CHANGE budget.overAction: warn (not set) -> ask'));
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it("refuses the lead's session as it writes with --yes, an untold run, a declined gesture and a turned-down proof, writing nothing", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const before = kit.files.get(CONFIG_PATH);
    const lead = await kit.run(['budget', 'setup', '--session', 'lead', '--over', 'ask', '--yes'], { ...options, env: { CLAUDECODE: '1', TEAMRIG_SESSION: 'lead' } });
    assert.equal(lead.code, EXIT.refused);
    assert.match(lead.stdout[0] ?? '', /the budget is an owner gate, so teamrig budget setup --yes is refused where an agent runs it \(CLAUDECODE is set: /);
    const untold = await ownerSetup(kit, { ...options, host: NO_SESSION_HOST }, '--over', 'ask', '--yes');
    assert.equal(untold.code, EXIT.refused);
    assert.deepEqual(world.prompts, []);
    world.gesture = 'decline';
    const declined = await ownerSetup(kit, options, '--over', 'ask', '--yes');
    assert.equal(declined.code, EXIT.refused);
    assert.match(declined.stdout[0] ?? '', /the owner declined the proof at the prompt; the budget is unchanged$/);
    world.gesture = 'approve';
    world.ready = false;
    const down = await ownerSetup(kit, options, '--over', 'ask', '--yes');
    assert.equal(down.code, EXIT.refused);
    assert.match(down.stdout[0] ?? '', /the owner proof is turned down: .*; the budget is unchanged$/);
    assert.equal(kit.files.get(CONFIG_PATH), before);
    assert.equal(kit.files.get(BACKUP), undefined);
  });

  it('asks no gesture when the budget already reads that way', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world, { enabled: true, overAction: 'ask' });
    const same = await ownerSetup(kit, options, '--over', 'ask', '--yes');
    assert.equal(same.code, EXIT.ok, same.stdout.join('\n'));
    assert.match(same.stdout[0] ?? '', /^UNCHANGED .*: the budget already reads this way$/);
    assert.deepEqual(world.prompts, []);
  });

  it("refuses the write when the budget changed while the owner's key was asked, keeping that change", async () => {
    const world = ownerProofWorld();
    let kit: CliHarness | undefined;
    const adapter = fakeOwnerProof(world);
    const racing: OwnerProofAdapter = {
      ...adapter,
      sign: async (keyId, digestHex) => {
        const text = kit?.files.get(CONFIG_PATH);
        const file: unknown = text === undefined ? undefined : JSON.parse(text);
        if (kit !== undefined && isRecord(file)) {
          await kit.files.write(CONFIG_PATH, JSON.stringify({ ...file, budget: { enabled: true, overAction: 'warn' } }));
        }
        return adapter.sign(keyId, digestHex);
      },
    };
    const proved = await provedTeam(world, {}, racing);
    kit = proved.kit;
    const result = await ownerSetup(kit, proved.options, '--over', 'ask', '--yes');
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /the budget changed while the owner's key was asked; nothing written, run budget setup again$/);
    assert.deepEqual(budgetIn(kit), { enabled: true, overAction: 'warn' });
  });

  it("wakes the sessions a release frees, the owner named as who released them", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world, { enabled: true, overAction: 'ask-lead' });
    await new WarnStore(kit.files, join(TEAM_HOME, 'state', 'usage', 'warn')).write('alpha', { ...emptyWarnState('2030-01-08'), held: true });
    const result = await ownerSetup(kit, options, '--over', 'warn', '--yes');
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.ok(result.stdout.includes('WOKE app-alpha: held past the daily budget, now free'), result.stdout.join('\n'));
    assert.match(kit.files.get(join(TEAM_HOME, 'state', 'inbox', 'alpha.md')) ?? '', /Budget: owner set the team budget to warn only/);
  });
});

describe('budgetSetupAct', () => {
  it('names each flag given in one order, --off and --quiet off included, and leaves the rest out', () => {
    assert.deepEqual(budgetSetupAct({ enabled: true }), ['budget', 'setup']);
    assert.deepEqual(budgetSetupAct({ enabled: false, quiet: 'off', quietAction: 'warn' }), ['budget', 'setup', '--off', '--quiet', 'off', '--quiet-action', 'warn']);
  });
});
