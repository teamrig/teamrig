import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { PolicyRule } from '../../config/types.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { readPolicyLog, type PolicyLogLine } from '../../model-range/policy-log.ts';
import { readOwnerActs } from '../../owner-acts/log.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../../owner-proof/port.ts';
import { CliHarness, CONFIG_PATH, KIT, TEAM_HOME, type CliResult, type RunOptions } from '../../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../../testing/fake-owner-proof.ts';
import { ok } from '../../testing/hired-team.ts';
import { shippedModels } from '../../testing/shipped-models.ts';
import { EXIT } from '../runtime.ts';
import { MAX_REASON_LENGTH, POLICY_OFF_NOTE, policySetAct } from './policy-set.ts';

const TEAM: JsonRecord = { sessions: ['lead', 'alpha', 'bravo'], roles: { lead: 'lead' } };
const USER_FILE = join(KIT, 'policy.json');
const LOG_FILE = join(KIT, 'policy-log.jsonl');
const BACKUP = join(TEAM_HOME, 'backups', 'config.policy-set.json');
const PERSON: RunOptions = { env: {} };
const AGENT: RunOptions = { env: { CLAUDECODE: '1', TEAMRIG_SESSION: 'alpha' } };
const WHY = ['--reason', 'lookups need no more'];

function refusal(result: CliResult): string {
  assert.equal(result.code, EXIT.refused, result.stdout.join('\n'));
  return result.stdout.join('\n');
}

function usage(result: CliResult): string {
  assert.equal(result.code, EXIT.usage, result.stdout.join('\n'));
  return result.stderr.join('\n');
}

function jsonOf(kit: CliHarness, path: string): JsonRecord {
  const text = kit.files.get(path);
  const value: unknown = text === undefined ? undefined : JSON.parse(text);
  assert.ok(isRecord(value), `${path} holds no JSON object`);
  return value;
}

function logOf(kit: CliHarness): readonly PolicyLogLine[] {
  return readPolicyLog(kit.files.get(LOG_FILE) ?? '').map((entry) => {
    assert.ok(entry.kind === 'change', 'an unreadable line was written');
    return entry.line;
  });
}

/** What each change left of the time it was written, which the harness clock sets. */
function withoutTime({ at, ...line }: PolicyLogLine): Omit<PolicyLogLine, 'at'> {
  assert.ok(Number.isFinite(Date.parse(at)));
  return line;
}

/** A team whose owner enrolled a key with the fake adapter, the world answering its prompts; a person's run. */
async function provedTeam(world: OwnerProofWorld, adapter: OwnerProofAdapter = fakeOwnerProof(world)): Promise<{ kit: CliHarness; options: RunOptions }> {
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const kit = new CliHarness({ ...TEAM, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
  return { kit, options: { env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

describe('policy set: the stores (T391)', () => {
  it('previews in any run, an agent run included, and writes nothing', async () => {
    const kit = new CliHarness(TEAM);
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await kit.run(['policy', 'set', '--project', '--kind', 'lookup', '--effort', '..medium', '--effort-usual', 'medium', ...WHY], AGENT));
    assert.deepEqual(result.stdout, ["PREVIEW the team's rule for lookup work: none -> effort ..medium, usual medium; nothing written (add --yes to write, in your own terminal)"]);
    assert.equal(kit.files.get(CONFIG_PATH), before);
    assert.equal(kit.files.get(LOG_FILE), undefined);
  });

  it("writes the team's rule, keeps the old config and logs the change", async () => {
    const kit = new CliHarness(TEAM);
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await kit.run(['policy', 'set', '--project', '--kind', 'lookup', '--effort', '..medium', '--effort-usual', 'medium', ...WHY, '--yes'], PERSON));
    assert.match(result.stdout[0] ?? '', /^SET the team's rule for lookup work: none -> effort \.\.medium, usual medium; the old config is at .*config\.policy-set\.json$/);
    assert.deepEqual(result.stdout.slice(1), [POLICY_OFF_NOTE]);
    const after: PolicyRule = { kind: 'lookup', effort: { highest: 'medium', usual: 'medium' } };
    assert.deepEqual(jsonOf(kit, CONFIG_PATH)['policy'], { rules: [after] });
    assert.equal(kit.files.get(BACKUP), before);
    assert.deepEqual(logOf(kit).map(withoutTime), [{ signed: false, scope: 'project', team: 'app', after, reason: 'lookups need no more' }]);
  });

  it("writes the person's own file and leaves the config alone", async () => {
    const kit = new CliHarness(TEAM);
    const before = kit.files.get(CONFIG_PATH);
    const result = ok(await kit.run(['policy', 'set', '--user', '--effort', 'low..', ...WHY, '--yes'], PERSON));
    assert.deepEqual(result.stdout, ['SET your own rule for every area and kind: none -> effort low..', POLICY_OFF_NOTE]);
    assert.deepEqual(jsonOf(kit, USER_FILE), { rules: [{ effort: { lowest: 'low' } }] });
    assert.equal(kit.files.get(CONFIG_PATH), before);
    assert.deepEqual(logOf(kit).map(withoutTime), [{ signed: false, scope: 'user', team: 'app', after: { effort: { lowest: 'low' } }, reason: 'lookups need no more' }]);
  });

  it("changes only the ends given of one session's rule, then clears it and drops the empty policy key", async () => {
    const stored: PolicyRule = { area: 'alpha', effort: { lowest: 'medium', highest: 'max' } };
    const kit = new CliHarness({ ...TEAM, policy: { rules: [stored] } });
    ok(await kit.run(['policy', 'set', '--area', 'alpha', '--effort', '..xhigh', '--effort-usual', 'high', ...WHY, '--yes'], PERSON));
    const edited: PolicyRule = { area: 'alpha', effort: { lowest: 'medium', highest: 'xhigh', usual: 'high' } };
    assert.deepEqual(jsonOf(kit, CONFIG_PATH)['policy'], { rules: [edited] });
    const cleared = ok(await kit.run(['policy', 'set', '--area', 'alpha', '--clear', ...WHY, '--yes'], PERSON));
    assert.match(cleared.stdout[0] ?? '', /^SET the team's rule for area alpha: effort medium\.\.xhigh, usual high -> none; /);
    assert.equal('policy' in jsonOf(kit, CONFIG_PATH), false);
    assert.deepEqual(logOf(kit).map(({ before, after }) => [before, after]), [[stored, edited], [edited, undefined]]);
  });

  it("takes model families of the host's ladder", async () => {
    const family = shippedModels().ladder?.families[0]?.name;
    assert.ok(family !== undefined, 'the shipped host has a ladder');
    const kit = new CliHarness(TEAM);
    ok(await kit.run(['policy', 'set', '--user', '--model', `${family}..`, ...WHY, '--yes'], PERSON));
    assert.deepEqual(jsonOf(kit, USER_FILE), { rules: [{ model: { lowest: family } }] });
  });
});

describe('policy set: what it refuses, writing nothing', () => {
  it("refuses --yes in an agent's run, for either store", async () => {
    const kit = new CliHarness(TEAM);
    const before = kit.files.get(CONFIG_PATH);
    for (const scope of ['--user', '--project']) {
      const text = refusal(await kit.run(['policy', 'set', scope, '--effort', 'low..', ...WHY, '--yes'], AGENT));
      assert.match(text, /only the person changes a model and effort range, so teamrig policy set --yes is refused where an agent runs it \(CLAUDECODE is set: /);
    }
    assert.equal(kit.files.get(CONFIG_PATH), before);
    assert.equal(kit.files.get(USER_FILE), undefined);
    assert.equal(kit.files.get(LOG_FILE), undefined);
  });

  it('refuses a line that names no one place, no change or no reason', async () => {
    const kit = new CliHarness(TEAM);
    const set = async (...words: readonly string[]): Promise<string> => usage(await kit.run(['policy', 'set', ...words], PERSON));
    assert.match(await set('--effort', 'low..', ...WHY), /exactly one of --user/);
    assert.match(await set('--user', '--project', '--effort', 'low..', ...WHY), /exactly one of --user/);
    assert.match(await set('--user', ...WHY), /needs an end to set/);
    assert.match(await set('--user', '--clear', '--pin', 'x', ...WHY), /--clear removes the whole rule, so it goes without --pin/);
    assert.match(await set('--user', '--effort', 'low', ...WHY), /is no range/);
    assert.match(await set('--user', '--effort', '..', ...WHY), /is no range/);
    assert.match(await set('--user', '--effort', 'low..huge', ...WHY), /"huge" is no effort level/);
    assert.match(await set('--user', '--kind', 'play', '--effort', 'low..', ...WHY), /"play" is no kind of work/);
    assert.match(await set('--user', '--effort', 'low..'), /--reason is required/);
    assert.match(await set('--user', '--effort', 'low..', '--reason', ' '), /--reason is empty/);
    assert.match(await set('--user', '--effort', 'low..', '--reason', 'two\nlines'), /--reason holds a line break/);
    assert.match(await set('--user', '--effort', 'low..', '--reason', 'x'.repeat(MAX_REASON_LENGTH + 1)), /more than 300/);
  });

  it('refuses a session the team has not, a family the host has not, a clear of no rule and a band left empty', async () => {
    const kit = new CliHarness(TEAM);
    const before = kit.files.get(CONFIG_PATH);
    const set = async (...words: readonly string[]): Promise<string> => refusal(await kit.run(['policy', 'set', ...words, ...WHY], PERSON));
    await set('--area', 'nobody', '--effort', 'low..');
    assert.match(await set('--project', '--model', 'no-such-family..'), /the lowest model no-such-family is no model family teamrig knows/);
    assert.match(await set('--project', '--clear'), /no rule is stored for every area and kind/);
    assert.match(await set('--project', '--effort', 'max..low'), /the change leaves no band for lead, work work: /);
    assert.equal(kit.files.get(CONFIG_PATH), before);
  });

  it("refuses to write over a person's file it cannot read whole, and a change that changes nothing", async () => {
    const kit = new CliHarness(TEAM);
    const broken = JSON.stringify({ rules: [], extra: true });
    await kit.files.write(USER_FILE, broken);
    assert.match(refusal(await kit.run(['policy', 'set', '--user', '--effort', 'low..', ...WHY, '--yes'], PERSON)), /extra: is no policy file key; .*mend the file first$/);
    assert.equal(kit.files.get(USER_FILE), broken);
    await kit.files.write(USER_FILE, JSON.stringify({ rules: [{ effort: { lowest: 'low' } }] }));
    assert.match(refusal(await kit.run(['policy', 'set', '--user', '--effort', 'low..', ...WHY, '--yes'], PERSON)), /holds these ends already$/);
    assert.equal(kit.files.get(LOG_FILE), undefined);
  });
});

describe("policy set with the owner proof on: the owner's key signs the change", () => {
  it('writes after one gesture, showing the act signed, and keeps the signed act', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const result = ok(await kit.run(['policy', 'set', '--area', 'alpha', '--effort', '..high', '--effort-usual', 'high', ...WHY, '--yes'], options));
    assert.match(result.stdout[0] ?? '', /-> effort \.\.high, usual high, signed by the owner's key; the old config is at /);
    assert.equal(result.stdout.length, 1);
    assert.equal(world.prompts.length, 1);
    assert.ok(result.stderr.includes("the owner's key is asked to sign: teamrig policy set --area alpha --effort ..high --effort-usual high --reason lookups need no more"), result.stderr.join('\n'));
    assert.deepEqual(logOf(kit).map(({ signed }) => signed), [true]);
    const acts = readOwnerActs(kit.files.get(join(TEAM_HOME, 'state', 'owner-acts.jsonl')) ?? '');
    const act = policySetAct({ store: 'project', place: { area: 'alpha' }, edit: { kind: 'set', ends: { effort: { highest: 'high', usual: 'high' } } }, reason: 'lookups need no more' });
    assert.deepEqual(acts.map((entry) => (entry.kind === 'act' ? entry.line.act : entry.why)), [act]);
  });

  it('writes nothing on a declined gesture, and asks none for a change it refuses', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedTeam(world);
    const before = kit.files.get(CONFIG_PATH);
    refusal(await kit.run(['policy', 'set', '--project', '--clear', ...WHY, '--yes'], options));
    assert.deepEqual(world.prompts, []);
    world.gesture = 'decline';
    assert.match(refusal(await kit.run(['policy', 'set', '--project', '--effort', 'low..', ...WHY, '--yes'], options)), /the owner declined the proof at the prompt; the range is unchanged$/);
    assert.equal(kit.files.get(CONFIG_PATH), before);
    assert.equal(kit.files.get(LOG_FILE), undefined);
  });

  it("refuses the write when the rules changed while the owner's key was asked, keeping that change", async () => {
    const world = ownerProofWorld();
    const meanwhile = JSON.stringify({ rules: [{ effort: { lowest: 'high' } }] });
    let kit: CliHarness | undefined;
    const adapter = fakeOwnerProof(world);
    const racing: OwnerProofAdapter = {
      ...adapter,
      sign: async (keyId, digestHex) => {
        await kit?.files.write(USER_FILE, meanwhile);
        return adapter.sign(keyId, digestHex);
      },
    };
    const proved = await provedTeam(world, racing);
    kit = proved.kit;
    assert.match(refusal(await kit.run(['policy', 'set', '--user', '--effort', 'low..', ...WHY, '--yes'], proved.options)), /the rules changed while this change was confirmed; nothing written/);
    assert.equal(kit.files.get(USER_FILE), meanwhile);
    assert.equal(kit.files.get(LOG_FILE), undefined);
  });
});

describe('policySetAct', () => {
  it('names the scope, the kind, each end in one order and the reason last, --yes left out', () => {
    const ends = { effort: { usual: 'high', lowest: 'low' }, model: { pin: 'p', usual: 'u', highest: 'h' } } as const;
    assert.deepEqual(policySetAct({ store: 'user', place: { kind: 'lookup' }, edit: { kind: 'set', ends }, reason: 'why' }), [
      'policy', 'set', '--user', '--kind', 'lookup', '--model', '..h', '--model-usual', 'u', '--pin', 'p', '--effort', 'low..', '--effort-usual', 'high', '--reason', 'why',
    ]);
    assert.deepEqual(policySetAct({ store: 'project', place: {}, edit: { kind: 'clear' }, reason: 'why' }), ['policy', 'set', '--project', '--clear', '--reason', 'why']);
  });
});
