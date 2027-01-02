import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import { BurstLog } from '../budget/burst-log.ts';
import type { Burst } from '../budget/burst-record.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { APP, CliHarness, TEAM, TEAM_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { ok } from '../testing/hired-team.ts';
import { teamConfigOf } from '../testing/team-tree.ts';
import { burstStartAct, OFF_NOTE } from './commands/burst.ts';
import { openKit } from './kit.ts';
import { EXIT } from './runtime.ts';

/**
 * The harness clock is Tuesday 2030-01-08 10:00 UTC; the status line's week resets on Monday 2030-01-14 01:00
 * UTC, so it started Monday 01-07 01:00 and its pace ends Monday 01-14 00:00. burst.surplusHours 167 opens the
 * surplus window at once; at 5% used, about 74% of the week is projected unused at the pace end.
 */
const RESET = Date.parse('2030-01-14T01:00:00Z');
const BURSTS = join(TEAM_HOME, 'state', 'usage', 'bursts.jsonl');
const HIRES = join(TEAM_HOME, 'state', 'hires.jsonl');
const TAB = '0000000a-0000-4000-8000-000000000001';
const OWNER_OK = ['--approved-by', 'the owner'];

function config(extra: JsonRecord = {}): JsonRecord {
  return {
    ...TEAM,
    budget: { enabled: true, weeklyLimitW: 1_000_000_000 },
    burst: { surplusHours: 167 },
    hiring: { policy: 'owner' },
    launch: { lead: { model: 'opus', effort: 'high' } },
    ...extra,
  };
}

/** Claude Code's status input: the week `usedPct` used. */
function status(usedPct: number): string {
  return JSON.stringify({ session_id: TAB, cwd: APP, workspace: { current_dir: APP }, rate_limits: { seven_day: { used_percentage: usedPct, resets_at: RESET / 1000 } } });
}

/** A team whose week is `usedPct` used, by the status line's reading. */
async function team(extra: JsonRecord = {}, usedPct = 5): Promise<CliHarness> {
  const kit = new CliHarness(config(extra));
  ok(await kit.run(['statusline'], { stdin: status(usedPct) }));
  return kit;
}

function lead(kit: CliHarness, ...argv: string[]): Promise<CliResult> {
  return kit.run([...argv, '--session', 'lead']);
}

/** Puts a second team on the Claude account, three sessions with no queued work: the app team's weight, so half the spare. */
async function shareAccount(kit: CliHarness): Promise<void> {
  await kit.files.write(teamConfigOf('web'), formatConfig({ configVersion: 1, sessions: ['lead', 'front', 'back'], roles: { lead: 'lead' } }));
}

function refusal(result: CliResult): string {
  assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
  return result.stdout.join('\n');
}

function usage(result: CliResult): string {
  assert.equal(result.code, EXIT.usage, [...result.stdout, ...result.stderr].join('\n'));
  return result.stderr.join('\n');
}

async function addTask(kit: CliHarness, owner: string): Promise<void> {
  ok(await lead(kit, 'add', '--owner', owner, '--title', `work for ${owner}`, '--description', 'the job', '--priority', 'p1'));
}

describe('burst', () => {
  it('shows the policy, the week, its surplus and what to run, and writes nothing', async () => {
    const kit = await team();
    assert.deepEqual(ok(await kit.run(['burst'])).stdout, [
      'POLICY burst.policy owner: the lead starts one once the owner approves it (--approved-by)',
      'WEEK 5.0% of the week used; the pace ends Mon 01-14 00:00 UTC, the reset is Mon 01-14 01:00 UTC',
      'SURPLUS about 74.2% of the week projected unused at the pace end (budget.targetPct 99.5%): worth a surplus burst now',
      'BURST none yet',
      'NEXT preview a surplus burst: teamrig burst start surplus --reason "<why>" --approved-by "<who>"',
    ]);
    assert.equal(kit.files.get(BURSTS), undefined);
  });

  it("prints the pace end and the reset on the team's clock", async () => {
    const kit = await team();
    const [, week] = ok(await kit.run(['burst'], { timeZone: 'Asia/Jerusalem' })).stdout;
    assert.equal(week, 'WEEK 5.0% of the week used; the pace ends Mon 01-14 02:00 IST, the reset is Mon 01-14 03:00 IST');
  });

  it('says when the surplus window opens, when the spare is too small, and when the week is unknown', async () => {
    const shut = await team({ burst: { surplusHours: 48 } });
    assert.match(ok(await shut.run(['burst'])).stdout.join('\n'), /SURPLUS .*; a surplus burst may start from Sat 01-12 01:00 UTC \(burst\.surplusHours 48 before the reset\)/);
    assert.match(ok(await shut.run(['burst'])).stdout.join('\n'), /NEXT for work due by a time, preview a deadline burst: teamrig burst start deadline --task <ids> --by <time> --stop-pct <n>/);
    const spent = await team({}, 30);
    assert.match(ok(await spent.run(['burst'])).stdout.join('\n'), /SURPLUS about 0\.0% .*: below burst\.minSparePct \(5\.0%\), so no surplus burst/);
    const unknown = new CliHarness(config({ budget: { enabled: true } }));
    assert.match(ok(await unknown.run(['burst'])).stdout.join('\n'), /WEEK the week's use or reset is unknown/);
    const off = await team({ burst: { policy: 'off', surplusHours: 167 } });
    const lines = ok(await off.run(['burst'])).stdout;
    assert.equal(lines[0], 'POLICY burst.policy off: the team takes no bursts');
    assert.ok(!lines.some((line) => line.startsWith('NEXT')), lines.join('\n'));
  });

  it("shows the team's part of the account's spare when another team shares the account", async () => {
    const kit = await team();
    await shareAccount(kit);
    assert.equal(
      ok(await kit.run(['burst'])).stdout[2],
      "SURPLUS about 37.1% of the week, this team's part of the account's 74.2%, projected unused at the pace end (budget.targetPct 99.5%): worth a surplus burst now",
    );
  });
});

describe('burst start', () => {
  it("refuses a surplus burst once another team on the account leaves the team's part of the spare below burst.minSparePct", async () => {
    const kit = await team({}, 18);
    ok(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'week-end surplus', ...OWNER_OK));
    await shareAccount(kit);
    assert.match(
      refusal(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'week-end surplus', ...OWNER_OK)),
      /only 4\.2% of the week, this team's part of the account's 8\.4%, is projected unused at the pace end, below burst\.minSparePct \(5\.0%\)/,
    );
  });

  it('previews a surplus burst for the whole team, then starts it with --yes', async () => {
    const kit = await team();
    const preview = ok(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'week-end surplus', ...OWNER_OK));
    assert.deepEqual(preview.stdout, [
      'PREVIEW a surplus burst until Mon 01-14 00:00 UTC or 99.5% of the week: app-lead, app-alpha, app-bravo each have a daily budget of at least 5.6%, up to 3 helpers at once. Nothing written (add --yes to write).',
      '  the week is at 5.0%; the burst may take it to 99.5% by Mon 01-14 00:00 UTC (budget.targetPct 99.5%)',
    ]);
    assert.equal(kit.files.get(BURSTS), undefined);
    const started = ok(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'week-end surplus', ...OWNER_OK, '--hires', '1', '--yes'));
    assert.match(started.stdout[0] ?? '', /^STARTED a surplus burst .* up to 3 helpers at once, 1 hire for the team\.$/);
    assert.match(started.stdout[2] ?? '', /^NEXT its sessions read it at their next turn; end it early: teamrig burst end --reason "<why>"; hire for it: teamrig hire <id> --burst/);
    const logged: unknown = JSON.parse(kit.files.get(BURSTS) ?? '');
    assert.ok(typeof logged === 'object' && logged !== null && 'approvedBy' in logged && logged.approvedBy === 'the owner');
    const shown = ok(await kit.run(['burst'])).stdout;
    assert.match(shown.join('\n'), /BURST in force: a surplus burst/);
    assert.match(shown.join('\n'), / {2}started Tue 01-08 10:00 UTC by app-lead, approved by the owner: week-end surplus/);
    assert.equal(shown.at(-1), 'NEXT end it early: teamrig burst end --reason "<why>"');
    assert.equal(started.stdout.at(-1), OFF_NOTE, 'a typed name approved it: no owner key is enrolled');
    assert.ok(!preview.stdout.includes(OFF_NOTE));
    assert.match(ok(await kit.run(['budget'])).stdout.join('\n'), /Budget: the lead started a surplus burst .*: app-lead, app-alpha, app-bravo each have a daily budget of at least/);
    assert.match(refusal(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'again', ...OWNER_OK)), /a surplus burst runs until .*; end it first/);
  });

  it('reads the floor in force from the week now, not from its start', async () => {
    const kit = await team({ burst: { policy: 'lead', surplusHours: 167 } });
    ok(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'week-end surplus', '--yes'));
    ok(await kit.run(['statusline'], { stdin: status(50) }));
    // 49.5% left over the 134 hours to the pace end is 8.9% a day, shared by three: the start's 5.6% would overspend.
    assert.match(ok(await kit.run(['burst'])).stdout.join('\n'), /BURST in force: a surplus burst .*: app-lead, app-alpha, app-bravo each have a daily budget of at least 3\.0%/);
    assert.match(ok(await kit.run(['budget'])).stdout.join('\n'), /Budget: the lead started a surplus burst .* each have a daily budget of at least 3\.0%/);
  });

  it("is the lead's, under burst.policy owner only with the owner's approval", async () => {
    const kit = await team();
    assert.match(refusal(await kit.run(['burst', 'start', 'surplus', '--reason', 'r', ...OWNER_OK, '--session', 'alpha'])), /only the lead \(app-lead\) starts a burst/);
    assert.match(refusal(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'r')), /burst\.policy is owner: .* --approved-by "<who>"/);
    const byLead = await team({ burst: { policy: 'lead', surplusHours: 167 } });
    assert.ok(!ok(await lead(byLead, 'burst', 'start', 'surplus', '--reason', 'r', '--yes')).stdout.includes(OFF_NOTE), 'burst.policy lead takes no approval');
    const off = await team({ burst: { policy: 'off' } });
    assert.match(refusal(await lead(off, 'burst', 'start', 'surplus', '--reason', 'r', ...OWNER_OK)), /burst\.policy is off/);
  });

  it("starts a deadline burst on its tasks' owners, with its stop % and deadline", async () => {
    const kit = await team();
    await addTask(kit, 'alpha');
    const args = ['burst', 'start', 'deadline', '--task', 'T1', '--by', '2030-01-08 20:00', '--stop-pct', '40', '--reason', 'release', ...OWNER_OK];
    assert.equal(
      ok(await lead(kit, ...args)).stdout[0],
      "PREVIEW a deadline burst for T1 (due Tue 01-08 20:00 UTC) until Tue 01-08 20:00 UTC or 40.0% of the week: app-alpha's daily budget is at least 35.0%, up to 3 helpers at once. Nothing written (add --yes to write).",
    );
    assert.match(ok(await lead(kit, ...args, '--sessions', 'alpha,bravo')).stdout[0] ?? '', /app-alpha, app-bravo each have a daily budget of at least 17\.5%/);
    assert.match(refusal(await lead(kit, 'burst', 'start', 'deadline', '--task', 'T1', '--by', '20:00', '--reason', 'r', ...OWNER_OK)), /needs --stop-pct/);
  });

  it('refuses tasks that are not open or not there, and flags that do not fit', async () => {
    const kit = await team();
    await addTask(kit, 'alpha');
    ok(await kit.run(['set', 'T1', '--status', 'dropped', '--note', 'not needed', '--session', 'alpha']));
    const deadline = ['burst', 'start', 'deadline', '--by', '20:00', '--stop-pct', '40', '--reason', 'r', ...OWNER_OK];
    assert.match(refusal(await lead(kit, ...deadline, '--task', 'T1')), /T1 is dropped: a burst works on open tasks only/);
    assert.match(refusal(await lead(kit, ...deadline, '--task', 'T9')), /T9 is not a task of the team/);
    assert.match(usage(await lead(kit, 'burst', 'start', 'surplus', '--task', 'T1', '--reason', 'r')), /a surplus burst takes neither/);
    assert.match(usage(await lead(kit, 'burst', 'start', 'sprint', '--reason', 'r')), /"sprint" is not a burst kind: surplus, deadline or rush/);
    assert.match(usage(await lead(kit, 'burst', 'start', 'surplus', '--reason', ' ')), /--reason needs a reason/);
    assert.match(usage(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'r', '--helpers', '1.5')), /--helpers "1\.5" is not a whole number of 0 or more/);
    assert.match(usage(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'r', '--hires', '-1')), /--hires "-1" is not a whole number/);
    assert.match(usage(await lead(kit, 'burst', 'start', 'deadline', '--task', 'T1', '--by', 'soon', '--stop-pct', '40', '--reason', 'r')), /--by "soon" is not HH:MM or YYYY-MM-DD HH:MM in UTC/);
    assert.match(refusal(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'r', ...OWNER_OK, '--helpers', '9')), /--helpers 9 is above burst\.maxHelpers \(3\)/);
  });
});

describe('burst start rush', () => {
  const RUSH = ['burst', 'start', 'rush', '--goal', 'PROD', '--by', '2030-01-11 16:00', '--stop-pct', '90', '--reason', 'release', ...OWNER_OK];

  async function withGoal(): Promise<CliHarness> {
    // A budget that holds (ask-lead, not the default warn), so the rush's overlay is seen to change it and to go.
    const kit = await team({ budget: { enabled: true, weeklyLimitW: 1_000_000_000, overAction: 'ask-lead' } });
    ok(await lead(kit, 'goal', 'add', 'PROD', '--title', 'Production', '--target', '2030-02-01'));
    return kit;
  }

  it('previews a rush for its goal on the whole team, then starts it, and the config reads with its holds only reporting', async () => {
    const kit = await withGoal();
    const configFile = kit.files.get(teamConfigOf('app'));
    assert.match(ok(await lead(kit, ...RUSH)).stdout[0] ?? '', /^PREVIEW a rush burst for goal PROD until Fri 01-11 16:00 UTC or 90\.0% of the week: app-lead, app-alpha, app-bravo each have/);
    const before = await openKit(kit.runtime(), 'app');
    assert.equal(before.rush, undefined);
    assert.ok(before.load.status === 'loaded' && before.load.config.budget.overAction === 'ask-lead');
    ok(await lead(kit, ...RUSH, '--yes'));
    const rushed = await openKit(kit.runtime(), 'app');
    assert.equal(rushed.rush?.goal, 'PROD');
    assert.ok(rushed.load.status === 'loaded' && rushed.load.config.budget.overAction === 'warn' && rushed.load.config.priorities.startHold.mode === 'warn');
    assert.equal(kit.files.get(teamConfigOf('app')), configFile, 'the rush never writes the config file');
    assert.match(ok(await kit.run(['burst'])).stdout.join('\n'), /a rush burst for goal PROD/);
    assert.match(ok(await kit.run(['budget'])).stdout[0] ?? '', /^RUSH goal PROD until Fri 01-11 16:00 UTC or 90\.0% of the week: the budget's holds only report/);
    assert.match(ok(await kit.run(['statusline'], { stdin: status(5) })).stdout[0] ?? '', /, RUSH PROD to Fri 01-11 16:00 UTC$/);
    ok(await lead(kit, 'burst', 'end', '--reason', 'shipped'));
    const ended = await openKit(kit.runtime(), 'app');
    assert.equal(ended.rush, undefined);
    assert.deepEqual(ended.load, before.load, 'once the rush ends the config reads as its file again');
  });

  it('refuses a goal the team does not have, --goal on another kind and --task on a rush', async () => {
    const kit = await withGoal();
    assert.match(refusal(await lead(kit, 'burst', 'start', 'rush', '--goal', 'BETA', '--by', '20:00', '--stop-pct', '90', '--reason', 'r', ...OWNER_OK)), /"BETA" is not a goal of the team: PROD/);
    assert.match(usage(await lead(kit, 'burst', 'start', 'surplus', '--goal', 'PROD', '--reason', 'r')), /--goal names the goal a rush works: only a rush takes it/);
    await addTask(kit, 'alpha');
    assert.match(usage(await lead(kit, ...RUSH, '--task', 'T1')), /--task names a deadline burst's work: a rush works its --goal's tasks/);
    assert.match(refusal(await lead(kit, 'burst', 'start', 'rush', '--by', '20:00', '--stop-pct', '90', '--reason', 'r', ...OWNER_OK)), /a rush needs --goal <tag>/);
  });
});

describe('burst end', () => {
  it('ends the burst in force for the lead, and names its hires to retire', async () => {
    const kit = await team();
    assert.match(refusal(await lead(kit, 'burst', 'end', '--reason', 'r')), /no burst is in force: nothing to end/);
    ok(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'surplus', ...OWNER_OK, '--hires', '1', '--yes'));
    ok(await lead(kit, 'hire', 'helper', '--scope', 'port the importer', '--reason', 'the burst', '--burst', '--yes'));
    assert.match(refusal(await kit.run(['burst', 'end', '--reason', 'r', '--session', 'alpha'])), /only the lead \(app-lead\) ends a burst/);
    assert.match(usage(await lead(kit, 'burst', 'end', '--reason', '')), /--reason needs a reason/);
    assert.deepEqual(ok(await lead(kit, 'burst', 'end', '--reason', 'the work is done')).stdout, [
      "ENDED the surplus burst started Tue 01-08 10:00 UTC: its sessions' daily budgets are the shared ones again",
      'NEXT retire its hires: teamrig retire helper',
    ]);
    assert.match(ok(await kit.run(['burst'])).stdout.join('\n'), /BURST none in force; the last, a surplus burst, started Tue 01-08 10:00 UTC \(surplus\)/);
  });
});

describe('hire --burst', () => {
  it("hires within the burst's hires, approved with the burst, and flags it RETIRE-DUE once the burst is over", async () => {
    const kit = await team();
    const job = ['--scope', 'port the importer', '--reason', 'the burst', '--burst'];
    assert.match(refusal(await lead(kit, 'hire', 'helper', ...job)), /no burst is in force: hire --burst hires for one \(teamrig burst\)/);
    ok(await lead(kit, 'burst', 'start', 'surplus', '--reason', 'surplus', ...OWNER_OK, '--hires', '1', '--yes'));
    assert.match(refusal(await lead(kit, 'hire', 'helper', ...job, '--model', 'haiku')), /a burst hire runs on the lead's model \(opus\), never another/);
    assert.match(refusal(await lead(kit, 'hire', 'helper', ...job, '--effort', 'medium')), /--effort medium is below the lead's high: a burst never lowers effort/);
    assert.deepEqual(kit.clock.sleeps, [], 'a refused hire waits for no reading of the CPU');
    const hired = ok(await kit.run(['hire', 'helper', ...job, '--effort', 'xhigh', '--yes', '--session', 'lead'], { timeZone: 'Asia/Jerusalem' }));
    assert.match(hired.stdout[0] ?? '', /^HIRED helper .*, for the burst started Tue 01-08 12:00 IST; the old config is at/, "on the team's clock");
    const record: unknown = JSON.parse(kit.files.get(HIRES) ?? '');
    assert.ok(typeof record === 'object' && record !== null && 'burst' in record && 'approvedBy' in record);
    assert.deepEqual([record.burst, record.approvedBy], ['2030-01-08T10:00:00.000Z', 'the owner']);
    assert.match(refusal(await lead(kit, 'hire', 'second', ...job)), /the burst allows 1 hire, and 1 is on the team/);
    assert.match(ok(await kit.run(['burst'])).stdout.join('\n'), / {2}its hires: app-helper \(1 of 1\)/);
    await addTask(kit, 'helper');
    assert.doesNotMatch(ok(await lead(kit, 'check', '--all')).stdout.join('\n'), /HIRE RETIRE-DUE/);
    ok(await lead(kit, 'burst', 'end', '--reason', 'done'));
    assert.match(ok(await lead(kit, 'check', '--all')).stdout.join('\n'), /HIRE RETIRE-DUE \(the burst it was hired for is over\) helper: retire it/);
  });
});

/** A burst.policy owner team whose owner enrolled a key with the fake adapter, the world answering its prompts; a person's run. */
async function keyedTeam(world: OwnerProofWorld, adapter: OwnerProofAdapter = fakeOwnerProof(world)): Promise<{ kit: CliHarness; options: RunOptions }> {
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const kit = await team({ owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  return { kit, options: { env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

const SURPLUS = ['burst', 'start', 'surplus', '--reason', 'week-end surplus'];

describe("burst start under burst.policy owner with an owner key enrolled: the owner's key approves it (T7419)", () => {
  it("starts after one gesture of the owner's key, recording the key as its approval, with no OFF note", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await keyedTeam(world);
    const started = await kit.run([...SURPLUS, '--hires', '1', '--yes'], options);
    assert.equal(started.code, EXIT.ok, [...started.stdout, ...started.stderr].join('\n'));
    assert.match(started.stdout[0] ?? '', /^STARTED a surplus burst .* The owner's key signed it\.$/);
    assert.equal(world.prompts.length, 1);
    assert.ok(started.stderr.some((line) => line.startsWith("the owner's key is asked to sign: teamrig burst start surplus --reason week-end surplus --sessions ")), started.stderr.join('\n'));
    assert.ok(!started.stdout.includes(OFF_NOTE));
    const logged: unknown = JSON.parse(kit.files.get(BURSTS) ?? '');
    assert.ok(typeof logged === 'object' && logged !== null && 'approvedBy' in logged && 'by' in logged);
    assert.deepEqual([logged.approvedBy, logged.by], ["the owner's key", 'lead']);
    assert.match(ok(await kit.run(['burst'])).stdout.join('\n'), / {2}started Tue 01-08 10:00 UTC by app-lead, approved by the owner's key: week-end surplus/);
  });

  it("shows the keyed policy, and a NEXT line with no --approved-by", async () => {
    const { kit } = await keyedTeam(ownerProofWorld());
    const lines = ok(await kit.run(['burst'])).stdout;
    assert.equal(lines[0], 'POLICY burst.policy owner: the owner starts one in their own run (--yes), their key signing it');
    assert.equal(lines.at(-1), 'NEXT preview a surplus burst: teamrig burst start surplus --reason "<why>"');
  });

  it('previews in any run, an agent run included, asking no gesture and writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await keyedTeam(world);
    const preview = ok(await kit.run(SURPLUS, { ...options, env: { CLAUDECODE: '1', TEAMRIG_SESSION: 'lead' } }));
    assert.match(preview.stdout[0] ?? '', /^PREVIEW a surplus burst .* Nothing written \(add --yes: the owner's key signs it\)\.$/);
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(BURSTS), undefined);
  });

  it('refuses --approved-by, an agent run, a declined gesture and a turned-down proof, writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await keyedTeam(world);
    assert.match(usage(await kit.run([...SURPLUS, ...OWNER_OK, '--yes'], options)), /an owner key is enrolled \(owner\.proof\), so the owner's key approves a burst under burst\.policy owner: drop --approved-by/);
    const agent = await kit.run([...SURPLUS, '--yes'], { ...options, env: { CLAUDECODE: '1', TEAMRIG_SESSION: 'lead' } });
    assert.match(refusal(agent), /a burst spends more of the week, an owner gate, so teamrig burst start --yes is refused where an agent runs it \(CLAUDECODE is set: /);
    assert.deepEqual(world.prompts, []);
    world.gesture = 'decline';
    assert.match(refusal(await kit.run([...SURPLUS, '--yes'], options)), /the owner declined the proof at the prompt; no burst started$/);
    world.gesture = 'approve';
    world.ready = false;
    assert.match(refusal(await kit.run([...SURPLUS, '--yes'], options)), /the owner proof is turned down: .*; no burst started$/);
    assert.equal(kit.files.get(BURSTS), undefined);
  });

  it("refuses the write when the bursts changed while the owner's key was asked, keeping that change", async () => {
    const world = ownerProofWorld();
    let kit: CliHarness | undefined;
    const adapter = fakeOwnerProof(world);
    const racing: OwnerProofAdapter = {
      ...adapter,
      sign: async (keyId, digestHex) => {
        if (kit !== undefined) {
          await new BurstLog(kit.files, BURSTS).append({ kind: 'end', burstAt: 0, reason: 'meanwhile', by: 'lead', at: 0 });
        }
        return adapter.sign(keyId, digestHex);
      },
    };
    const keyed = await keyedTeam(world, racing);
    kit = keyed.kit;
    assert.match(refusal(await kit.run([...SURPLUS, '--yes'], keyed.options)), /the bursts changed while the owner's key was asked; nothing written, run burst start again$/);
    assert.equal((kit.files.get(BURSTS) ?? '').trim().split('\n').length, 1);
  });
});

describe('burstStartAct', () => {
  it('names the burst as decided, its sessions by id, caps and end filled in, and its tasks or goal when set', () => {
    const base: Burst = { kind: 'deadline', sessions: ['alpha', 'bravo'], helpers: 3, hires: 0, dailyPct: 17.5, stopPct: 40, endsAt: Date.parse('2030-01-08T20:00:00Z'), tasks: ['T1', 'T2'], deadline: Date.parse('2030-01-08T20:00:00Z'), reason: 'release', by: 'lead', at: 0 };
    assert.deepEqual(burstStartAct(base), ['burst', 'start', 'deadline', '--reason', 'release', '--sessions', 'alpha,bravo', '--helpers', '3', '--hires', '0', '--stop-pct', '40', '--ends', '2030-01-08T20:00:00.000Z', '--task', 'T1,T2']);
    assert.deepEqual(burstStartAct({ ...base, kind: 'rush', tasks: [], goal: 'PROD', stopPct: 99.5 }).slice(-6), ['--stop-pct', '99.5', '--ends', '2030-01-08T20:00:00.000Z', '--goal', 'PROD']);
  });
});
