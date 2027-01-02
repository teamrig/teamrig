import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import type { HireRecord } from '../hiring/record.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { homeCloseOf, SessionLog } from '../sessions/log.ts';
import { SessionRecordStore } from '../sessions/record.ts';
import { FakeCpuCounters } from '../testing/fake-cpu-counters.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { APP, CliHarness, CONFIG_PATH, KIT, TEAM_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { hireAct, OFF_NOTE } from './commands/hire.ts';
import { OWNER_KEY_APPROVAL } from './owner-proof-act.ts';
import { EXIT } from './runtime.ts';

const BACKUP = join(TEAM_HOME, 'backups', 'config.hire.json');
const HIRES = join(TEAM_HOME, 'state', 'hires.jsonl');
const SESSION_LOG = join(TEAM_HOME, 'state', 'session-log.jsonl');
const LEAD_TEAM: JsonRecord = { sessions: ['lead', 'alpha'], roles: { lead: 'lead' }, hiring: { policy: 'lead' }, launch: { lead: { model: 'opus', effort: 'high' } } };
const JOB = ['--scope', 'port the importer', '--reason', 'release week'];

function hire(kit: CliHarness, ...argv: string[]): Promise<CliResult> {
  return kit.run(['hire', ...argv, '--session', 'lead']);
}

function configOf(kit: CliHarness): JsonRecord {
  const text = kit.files.get(CONFIG_PATH);
  const config: unknown = text === undefined ? undefined : JSON.parse(text);
  assert.ok(isRecord(config));
  return config;
}

/** A team on a host with no room for one more session: its lead holds 2000 MB of a commit charge near its limit. */
async function fullHost(team: JsonRecord): Promise<{ readonly kit: CliHarness; readonly memory: FakeHostMemory }> {
  const kit = new CliHarness(team);
  const records = new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') });
  await records.write('lead', { claudePid: 6900, hostSession: 'claude-lead', at: '2030-01-08T09:00:00.000Z' });
  const lead = { pid: 6900, parent: 1, bytes: 800 * 2 ** 20, committed: 2000 * 2 ** 20 };
  const memory = new FakeHostMemory().lists([lead], { usedMb: 91_000, limitMb: 100_000 });
  memory.free = 20_000;
  return { kit, memory };
}

function refusal(result: CliResult): string {
  assert.equal(result.code, EXIT.refused, result.stdout.join('\n'));
  return result.stdout.join('\n');
}

describe('hire', () => {
  it('previews the hire and writes nothing without --yes', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    const result = await hire(kit, 'helper', ...JOB);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, [
      'PREVIEW hire helper (name app-helper) for "port the importer": model opus at high effort, review by 2030-01-15; nothing written (add --yes to write)',
    ]);
    assert.equal(kit.files.get(CONFIG_PATH), formatConfig(LEAD_TEAM));
    assert.equal(kit.files.get(HIRES), undefined);
  });

  it("says the model and effort a hire left to the team's defaults starts on", async () => {
    const kit = new CliHarness({ ...LEAD_TEAM, open: { model: 'sonnet', effort: 'medium' } });
    const result = await hire(kit, 'helper', ...JOB);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stdout.join('\n'), /^PREVIEW hire helper \(name app-helper\) for "port the importer": model sonnet at medium effort, review by/);
  });

  it('logs the hire and writes the session with --yes, keeping the old config first', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    const result = await hire(kit, 'helper', ...JOB, '--name', 'hand', '--effort', 'xhigh', '--review', '2030-01-10', '--yes');
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stdout[0] ?? '', /^HIRED helper \(name hand\) for "port the importer": model opus at xhigh effort, review by 2030-01-10; the old config is at .*config\.hire\.json$/);
    assert.match(result.stdout[1] ?? '', /^NEXT give it its first task: teamrig add --owner helper --title "<task>" --description "<what and why>" --session lead; then open it: teamrig open helper$/);
    const config = configOf(kit);
    assert.deepEqual(config['sessions'], ['lead', 'alpha', 'helper']);
    assert.deepEqual(config['names'], { helper: 'hand' });
    assert.deepEqual(config['launch'], { lead: { model: 'opus', effort: 'high' }, helper: { model: 'opus', effort: 'xhigh' } });
    assert.deepEqual(config['budget'], LEAD_TEAM['budget'], 'a hire gets no fixed daily budget');
    assert.equal(kit.files.get(BACKUP), formatConfig(LEAD_TEAM));
    const logged: unknown = JSON.parse(kit.files.get(HIRES) ?? '');
    assert.ok(isRecord(logged));
    assert.equal(logged['session'], 'helper');
    assert.equal(logged['by'], 'lead');
    const read = await kit.run(['config', 'validate']);
    assert.equal(read.code, EXIT.ok, read.stdout.join('\n'));
  });

  it('hires a session home with --yes when the host has no room for one more, and says so first (T1364)', async () => {
    const short =
      'no room on the host to open helper, counted at 800 MB resident and 2000 MB committed: with it the commit charge would be 93000 MB, over 92% of its ' +
      '100000 MB limit (open.headroom.commitMaxPct). Close a session first: teamrig sessions lists what each one holds';
    const next = 'NEXT give it its first task: teamrig add --owner helper --title "<task>" --description "<what and why>" --session lead; ';
    const { kit, memory } = await fullHost({ ...LEAD_TEAM, host: { cpuMaxPct: 100 } });
    const preview = await kit.run(['hire', 'helper', ...JOB, '--session', 'lead'], { memory });
    assert.equal(preview.code, EXIT.ok, preview.stderr.join('\n'));
    assert.equal(preview.stdout.at(-1), `NOTE ${short}; with --yes it is hired home, closed until there is room`);
    assert.equal(kit.files.get(SESSION_LOG), undefined);

    const hired = await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], { memory });
    assert.equal(hired.code, EXIT.ok, hired.stdout.join('\n'));
    assert.match(hired.stdout[0] ?? '', /^HIRED helper \(name app-helper\) for "port the importer": .*, home until the host has room; the old config is at /);
    assert.deepEqual(hired.stdout.slice(1), [`NOTE ${short}`, `${next}the idle pass opens it once it has work and the host has room; or, once the host has room, open it: teamrig open helper`]);
    assert.deepEqual(configOf(kit)['sessions'], ['lead', 'alpha', 'helper']);
    const home = homeCloseOf('helper', 'lead', new Date(kit.clock.now()).toISOString());
    assert.deepEqual(await new SessionLog(kit.files, SESSION_LOG).read(), { records: [home], skipped: 0 });

    const idleOff = await fullHost({ ...LEAD_TEAM, open: { idle: { mode: 'dry-run' } } });
    const byHand = await idleOff.kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], { memory: idleOff.memory });
    assert.equal(byHand.stdout.at(-1), `${next}once the host has room, open it: teamrig open helper`, 'with the idle pass not on, it is opened by hand');
  });

  it("hires a session home with --yes when the team is at open.headroom.maxTabs, naming the cap (T5479)", async () => {
    const kit = new CliHarness({ ...LEAD_TEAM, open: { headroom: { maxTabs: 1 } } });
    await new SessionRecordStore(kit.files, { sessions: join(TEAM_HOME, 'state', 'sessions') }).write('lead', { claudePid: 6900, hostSession: 'claude-lead', at: '2030-01-08T09:00:00.000Z' });
    const memory = new FakeHostMemory().lists([{ pid: 6900, parent: 1, bytes: 800 * 2 ** 20 }]);
    memory.free = 20_000;
    const hired = await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], { memory });
    assert.equal(hired.code, EXIT.ok, hired.stdout.join('\n'));
    assert.match(hired.stdout[0] ?? '', /, home until the host has room; /);
    assert.match(hired.stdout[1] ?? '', /^NOTE no room on the host to open helper, .*: the team has 1 tab open, at its cap of 1 \(open\.headroom\.maxTabs\)\. /);
    assert.deepEqual(configOf(kit)['sessions'], ['lead', 'alpha', 'helper']);
  });

  it('hires a session home while the CPU is full, listing no start of its own (T8427)', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    const memory = new FakeHostMemory();
    const hired = await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], { memory, cpu: new FakeCpuCounters(kit.clock, 100) });
    assert.equal(hired.code, EXIT.ok, hired.stdout.join('\n'));
    assert.match(hired.stdout[0] ?? '', /, home until the host has room; /);
    assert.match(hired.stdout[1] ?? '', /^NOTE no room on the host to open helper: host CPU 100% busy; nothing new starts over 95% \(host\.cpuMaxPct\)\. /);
    assert.deepEqual([kit.files.get(join(KIT, 'host.lock.cpu-starts')), memory.processLists], [undefined, 0]);
  });

  it('hires a third session beside two earlier hires: no cap bounds hiring', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    for (const id of ['helper', 'second', 'third']) {
      const result = await hire(kit, id, ...JOB, '--yes');
      assert.equal(result.code, EXIT.ok, `${id}: ${result.stdout.join('\n')}`);
    }
    assert.deepEqual(configOf(kit)['sessions'], ['lead', 'alpha', 'helper', 'second', 'third']);
  });

  it("lets a sub-lead hire into its own group, on the lead's launch", async () => {
    const kit = new CliHarness({ ...LEAD_TEAM, sessions: ['lead', 'alpha', 'beta'], leads: { alpha: ['beta'] } });
    const result = await kit.run(['hire', 'helper', ...JOB, '--session', 'alpha', '--yes']);
    assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
    assert.match(result.stdout[0] ?? '', /^HIRED helper \(name app-helper\) for "port the importer", led by app-alpha: model opus at high effort, /);
    const config = configOf(kit);
    assert.deepEqual(config['leads'], { alpha: ['beta', 'helper'] });
    assert.deepEqual(config['sessions'], ['lead', 'alpha', 'beta', 'helper']);
    assert.match(refusal(await kit.run(['hire', 'second', ...JOB, '--session', 'beta'])), /only a lead hires sessions/);
  });

  it('is for a lead only, and follows hiring.policy', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    assert.match(refusal(await kit.run(['hire', 'helper', ...JOB, '--session', 'alpha'])), /only a lead hires sessions: the lead \(lead\), or a sub-lead into its own group/);
    const owner = new CliHarness({ ...LEAD_TEAM, hiring: { policy: 'owner' } });
    assert.match(refusal(await hire(owner, 'helper', ...JOB)), /--approved-by/);
    assert.equal((await hire(owner, 'helper', ...JOB, '--approved-by', 'the owner')).code, EXIT.ok);
  });

  it('refuses a name the config or another team already gives a session', async () => {
    const kit = new CliHarness({ ...LEAD_TEAM, names: { alpha: 'hand' } });
    assert.match(refusal(await hire(kit, 'helper', ...JOB, '--name', 'hand')), /nothing written: names/);
    await kit.files.write(join(KIT, 'teams', 'other', 'config.json'), formatConfig({ sessions: ['boss', 'x'], roles: { lead: 'boss' }, names: { x: 'app-helper' } }));
    assert.match(refusal(await hire(kit, 'helper', ...JOB)), /nothing written: app-helper is the session name of .*other\/x.*machine-wide/);
    assert.equal(kit.files.get(HIRES), undefined);
  });

  it('keeps a hired session to a new review day: a preview first, then only the hire log changes', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    assert.equal((await hire(kit, 'helper', ...JOB, '--yes')).code, EXIT.ok);
    const hired = configOf(kit);
    const keepArgs = ['helper', '--review', '2030-02-01', '--reason', 'the importer grew'];
    const preview = await hire(kit, ...keepArgs);
    assert.equal(preview.code, EXIT.ok, preview.stdout.join('\n'));
    assert.deepEqual(preview.stdout, ['PREVIEW keep helper on the team, review by 2030-02-01 (was 2030-01-15): "the importer grew"; nothing written (add --yes to write)']);
    assert.equal(kit.files.get(HIRES)?.split('\n').filter((line) => line !== '').length, 1);
    const kept = await hire(kit, ...keepArgs, '--yes');
    assert.equal(kept.code, EXIT.ok, kept.stdout.join('\n'));
    assert.deepEqual(kept.stdout, ['KEPT helper on the team, review by 2030-02-01 (was 2030-01-15)']);
    assert.deepEqual(configOf(kit), hired, 'a keep writes no config');
    const lines = (kit.files.get(HIRES) ?? '').split('\n').filter((line) => line !== '');
    const logged: unknown = JSON.parse(lines.at(-1) ?? '');
    assert.ok(isRecord(logged));
    assert.deepEqual([logged['kind'], logged['session'], logged['reviewBy'], logged['reason'], logged['by']], ['keep', 'helper', '2030-02-01', 'the importer grew', 'lead']);
    assert.deepEqual((await hire(kit, 'helper', '--review', '2030-03-01', '--reason', 'still porting')).stdout.at(-1), 'PREVIEW keep helper on the team, review by 2030-03-01 (was 2030-02-01): "still porting"; nothing written (add --yes to write)');
  });

  it("lets a sub-lead keep its own group's hire, and refuses every other session and a set-up session", async () => {
    const kit = new CliHarness({ ...LEAD_TEAM, sessions: ['lead', 'alpha', 'beta'], leads: { alpha: ['beta'] } });
    assert.equal((await kit.run(['hire', 'helper', ...JOB, '--session', 'alpha', '--yes'])).code, EXIT.ok);
    const keepArgs = ['hire', 'helper', '--review', '2030-02-01', '--reason', 'the importer grew', '--yes'];
    assert.equal((await kit.run([...keepArgs, '--session', 'alpha'])).code, EXIT.ok);
    const notLead = 'REFUSED only a lead over the session keeps it (the lead, or its sub-lead): the leader decides which workers the team needs';
    assert.equal(refusal(await kit.run([...keepArgs, '--session', 'beta'])), notLead);
    assert.equal(refusal(await kit.run([...keepArgs, '--session', 'helper'])), notLead);
    assert.equal(refusal(await hire(kit, 'beta', '--review', '2030-02-01', '--reason', 'x')), 'REFUSED beta is set up with the team, not hired: it has no review day to keep');
  });

  it('refuses a session already on the team without --review, and a keep given a hire-only flag or no reason', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    assert.equal((await hire(kit, 'helper', ...JOB, '--yes')).code, EXIT.ok);
    assert.equal(refusal(await hire(kit, 'alpha', ...JOB)), 'REFUSED alpha is already on the team: a hired session is kept with --review <YYYY-MM-DD> --reason "<why>"');
    assert.match(refusal(await hire(kit, 'helper', ...JOB)), /^REFUSED helper is already on the team: /);
    for (const extra of [['--scope', 'x'], ['--role', 'security'], ['--name', 'hand'], ['--model', 'opus'], ['--effort', 'high'], ['--approved-by', 'the owner'], ['--burst']]) {
      const result = await hire(kit, 'helper', '--review', '2030-02-01', '--reason', 'x', ...extra);
      assert.equal(result.code, EXIT.usage, extra.join(' '));
      assert.match(result.stderr.join('\n'), /a keep of helper changes only its review day/);
    }
    assert.equal((await hire(kit, 'helper', '--review', '2030-02-01')).code, EXIT.usage);
    assert.match(refusal(await hire(kit, 'helper', '--review', '2030-01-07', '--reason', 'x')), /has passed/);
    assert.equal(kit.files.get(HIRES)?.split('\n').filter((line) => line !== '').length, 1);
  });

  it("hires the team's unheld security reviewer from its brief with --role, and refuses a role held or unknown (T5477)", async () => {
    const kit = new CliHarness(LEAD_TEAM);
    const result = await hire(kit, 'guard', '--role', 'security', '--yes');
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stdout[0] ?? '', /^HIRED guard \(name app-guard\) for "Security reviewer \(roles\.securityReviewer\): /);
    const config = configOf(kit);
    assert.deepEqual(config['roles'], { lead: 'lead', securityReviewer: 'guard' });
    const logged: unknown = JSON.parse(kit.files.get(HIRES) ?? '');
    assert.ok(isRecord(logged));
    assert.equal(logged['reason'], 'the team has no security reviewer (roles.securityReviewer)');
    assert.match(refusal(await hire(kit, 'warden', '--role', 'security')), /^REFUSED roles\.securityReviewer is held by guard already: /);
    const own = await hire(kit, 'ship', '--role', 'delivery', ...JOB);
    assert.equal(own.code, EXIT.ok, own.stderr.join('\n'));
    assert.match(own.stdout[0] ?? '', /for "port the importer"/, 'a --scope given wins over the brief');
    const unknown = await hire(kit, 'other', '--role', 'lead');
    assert.equal(unknown.code, EXIT.usage);
    assert.match(unknown.stderr.join('\n'), /--role "lead" is not one of security, delivery, performance/);
  });

  it('hires a performance owner from its brief with --role, on a team of any size (T8466)', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    const result = await hire(kit, 'perf', '--role', 'performance', '--yes');
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stdout[0] ?? '', /^HIRED perf \(name app-perf\) for "Performance owner \(roles\.performanceOwner\): /);
    assert.deepEqual(configOf(kit)['roles'], { lead: 'lead', performanceOwner: 'perf' });
  });

  it('refuses bad flags', async () => {
    const kit = new CliHarness(LEAD_TEAM);
    assert.equal((await hire(kit, 'helper', '--scope', 'x')).code, EXIT.usage);
    assert.equal((await hire(kit, 'helper', ...JOB, '--effort', 'extreme')).code, EXIT.usage);
    // --daily-pct went with the fixed daily budgets.
    assert.equal((await hire(kit, 'helper', ...JOB, '--daily-pct', '1')).code, EXIT.usage);
    assert.equal((await hire(kit, ...JOB)).code, EXIT.usage);
  });

  it('notes under hiring.policy owner with no key enrolled that a typed name approved the hire; hiring.policy lead does not', async () => {
    const owner = new CliHarness({ ...LEAD_TEAM, hiring: { policy: 'owner' } });
    const hired = await hire(owner, 'helper', ...JOB, '--approved-by', 'the owner', '--yes');
    assert.equal(hired.code, EXIT.ok, hired.stdout.join('\n'));
    assert.equal(hired.stdout.at(-1), OFF_NOTE);
    const byLead = await hire(new CliHarness(LEAD_TEAM), 'helper', ...JOB, '--yes');
    assert.ok(!byLead.stdout.includes(OFF_NOTE));
  });
});

const KEY_PROMPT = "the owner's key is asked to sign: teamrig hire helper --scope port the importer --reason release week --model opus --effort high --review 2030-01-15 --session lead";

/** A hiring.policy owner team whose owner enrolled a key with the fake adapter, the world answering its prompts; a person's run by default. */
async function provedTeam(world: OwnerProofWorld, extra: JsonRecord = {}, adapter: OwnerProofAdapter = fakeOwnerProof(world)): Promise<{ kit: CliHarness; options: RunOptions }> {
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const kit = new CliHarness({ ...LEAD_TEAM, hiring: { policy: 'owner' }, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } }, ...extra });
  return { kit, options: { env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

function loggedHires(kit: CliHarness): JsonRecord[] {
  return (kit.files.get(HIRES) ?? '')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const record: unknown = JSON.parse(line);
      assert.ok(isRecord(record));
      return record;
    });
}

describe("hire under hiring.policy owner with an owner key enrolled: the owner's key signs it (T7420)", () => {
  it("hires after one gesture of the owner's key, showing the hire signed on stderr and recording the key as its approver", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const result = await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], options);
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.match(result.stdout[0] ?? '', /^HIRED helper \(name app-helper\) for "port the importer": model opus at high effort, review by 2030-01-15, signed by the owner's key; the old config is at .*config\.hire\.json$/);
    assert.equal(world.prompts.length, 1);
    assert.ok(result.stderr.includes(KEY_PROMPT), result.stderr.join('\n'));
    assert.ok(!result.stdout.includes(OFF_NOTE));
    assert.deepEqual(configOf(kit)['sessions'], ['lead', 'alpha', 'helper']);
    assert.deepEqual(loggedHires(kit).map((record) => [record['session'], record['approvedBy']]), [['helper', OWNER_KEY_APPROVAL]]);
  });

  it('previews without --yes in any run, an agent run included, asking no gesture and writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const before = kit.files.get(CONFIG_PATH);
    const preview = await kit.run(['hire', 'helper', ...JOB, '--session', 'lead'], { ...options, env: { CLAUDECODE: '1' } });
    assert.equal(preview.code, EXIT.ok, preview.stdout.join('\n'));
    assert.deepEqual(preview.stdout, ['PREVIEW hire helper (name app-helper) for "port the importer": model opus at high effort, review by 2030-01-15; nothing written (add --yes: the owner\'s key signs it)']);
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it('refuses --approved-by, an agent run, a declined gesture and a turned-down proof, writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const before = kit.files.get(CONFIG_PATH);
    const typed = await kit.run(['hire', 'helper', ...JOB, '--approved-by', 'the owner', '--yes', '--session', 'lead'], options);
    assert.equal(typed.code, EXIT.usage);
    assert.match(typed.stderr.join('\n'), /an owner key is enrolled \(owner\.proof\), so the owner's key approves a hire under hiring\.policy owner: drop --approved-by/);
    const agent = await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], { ...options, env: { CLAUDECODE: '1' } });
    assert.match(refusal(agent), /a hire adds a session, an owner gate under hiring\.policy owner, so teamrig hire --yes is refused where an agent runs it \(CLAUDECODE is set: /);
    assert.deepEqual(world.prompts, []);
    world.gesture = 'decline';
    assert.match(refusal(await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], options)), /the owner declined the proof at the prompt; nothing written$/);
    world.gesture = 'approve';
    world.ready = false;
    assert.match(refusal(await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], options)), /the owner proof is turned down: .*; nothing written$/);
    assert.equal(kit.files.get(CONFIG_PATH), before);
    assert.equal(kit.files.get(HIRES), undefined);
    assert.equal(kit.files.get(BACKUP), undefined);
  });

  it('asks no gesture for a hire the plan refuses', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world, { names: { alpha: 'hand' } });
    assert.match(refusal(await kit.run(['hire', 'helper', ...JOB, '--name', 'hand', '--yes', '--session', 'lead'], options)), /nothing written: names/);
    assert.match(refusal(await kit.run(['hire', 'helper', ...JOB, '--review', '2030-01-07', '--yes', '--session', 'lead'], options)), /has passed/);
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(HIRES), undefined);
  });

  it("refuses the write when the team changed while the owner's key was asked, keeping that change", async () => {
    const world = ownerProofWorld();
    let kit: CliHarness | undefined;
    const adapter = fakeOwnerProof(world);
    const racing: OwnerProofAdapter = {
      ...adapter,
      sign: async (keyId, digestHex) => {
        const text = kit?.files.get(CONFIG_PATH);
        const file: unknown = text === undefined ? undefined : JSON.parse(text);
        if (kit !== undefined && isRecord(file)) {
          await kit.files.write(CONFIG_PATH, JSON.stringify({ ...file, sessions: ['lead', 'alpha', 'bravo'] }));
        }
        return adapter.sign(keyId, digestHex);
      },
    };
    const proved = await provedTeam(world, {}, racing);
    kit = proved.kit;
    assert.match(refusal(await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], proved.options)), /the hire or the team changed while the owner's key was asked; nothing written, run hire again$/);
    assert.deepEqual(configOf(kit)['sessions'], ['lead', 'alpha', 'bravo']);
    assert.equal(kit.files.get(HIRES), undefined);
  });

  it('keeps a hired session to a new review day in an agent run: a keep adds no session, so it takes no key', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    assert.equal((await kit.run(['hire', 'helper', ...JOB, '--yes', '--session', 'lead'], options)).code, EXIT.ok);
    const kept = await kit.run(['hire', 'helper', '--review', '2030-02-01', '--reason', 'the importer grew', '--yes', '--session', 'lead'], { ...options, env: { CLAUDECODE: '1' } });
    assert.equal(kept.code, EXIT.ok, kept.stdout.join('\n'));
    assert.deepEqual(kept.stdout, ['KEPT helper on the team, review by 2030-02-01 (was 2030-01-15)']);
    assert.equal(world.prompts.length, 1, 'only the hire asked the key');
  });

  // A key-signed burst does not yet carry its approval to the hires made for it, so each still asks the key (T7443).
  it("asks the owner's key for a burst hire too, the burst itself signed by the key", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world, { budget: { enabled: true, weeklyLimitW: 1_000_000_000 }, burst: { surplusHours: 167 } });
    const status = { session_id: '0000000a-0000-4000-8000-000000000001', cwd: APP, workspace: { current_dir: APP }, rate_limits: { seven_day: { used_percentage: 5, resets_at: Date.parse('2030-01-14T01:00:00Z') / 1000 } } };
    assert.equal((await kit.run(['statusline'], { stdin: JSON.stringify(status) })).code, EXIT.ok);
    const started = await kit.run(['burst', 'start', 'surplus', '--reason', 'surplus', '--hires', '1', '--yes', '--session', 'lead'], options);
    assert.equal(started.code, EXIT.ok, [...started.stdout, ...started.stderr].join('\n'));
    const asked = world.prompts.length;
    const hired = await kit.run(['hire', 'helper', ...JOB, '--burst', '--yes', '--session', 'lead'], options);
    assert.equal(hired.code, EXIT.ok, [...hired.stdout, ...hired.stderr].join('\n'));
    assert.equal(world.prompts.length, asked + 1);
    assert.ok(hired.stderr.some((line) => line.startsWith("the owner's key is asked to sign: teamrig hire helper ") && line.includes(' --burst 2030-01-08T10:00:00.000Z --session lead')), hired.stderr.join('\n'));
    assert.deepEqual(loggedHires(kit).map((record) => [record['burst'], record['approvedBy']]), [['2030-01-08T10:00:00.000Z', OWNER_KEY_APPROVAL]]);
  });
});

describe('hireAct', () => {
  const record: HireRecord = { kind: 'hire', session: 'helper', scope: 'port', reason: 'release', reviewBy: '2030-01-15', by: 'lead', at: 0 };

  it('names the hire as planned, the hirer by session id, with --yes and any typed approver left out', () => {
    assert.deepEqual(hireAct({}, record), ['hire', 'helper', '--scope', 'port', '--reason', 'release', '--review', '2030-01-15', '--session', 'lead']);
  });

  it('adds the role, name, launch and burst it was planned with', () => {
    const full: HireRecord = { ...record, model: 'opus', effort: 'xhigh', burst: Date.parse('2030-01-08T10:00:00.000Z'), approvedBy: 'anyone' };
    assert.deepEqual(hireAct({ role: 'securityReviewer', name: 'hand' }, full), [
      'hire', 'helper', '--scope', 'port', '--reason', 'release', '--role', 'securityReviewer', '--name', 'hand', '--model', 'opus', '--effort', 'xhigh',
      '--review', '2030-01-15', '--burst', '2030-01-08T10:00:00.000Z', '--session', 'lead',
    ]);
  });
});
