import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { localPath } from '../core/local-path.ts';
import type { Grant } from '../delegations/log.ts';
import { grantAct } from '../delegations/owner-act.ts';
import { JsonlRenameLog } from '../names/log.ts';
import { NO_OWNER_PROOF } from '../owner-proof/port.ts';
import { parseOwnerProofRecord } from '../owner-proof/record.ts';
import { APP, CliHarness, TEAM, TEAM_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { ok } from '../testing/hired-team.ts';
import { openTeamKit, requireConfig } from './kit.ts';
import { readLeadStart } from './lead-start.ts';
import { EXIT } from './runtime.ts';
import { loadTree } from './tree.ts';

const LOG = join(TEAM_HOME, 'state', 'delegations.jsonl');
const DOC = join(APP, 'conditions.md');
const DOC_TEXT = 'Rebuildable data only: scores and derived counts.\n';
const DOC_SHA = createHash('sha256').update(DOC_TEXT).digest('hex');
/** The owner typing at a terminal of their own: no CLAUDECODE, stdin and stdout a terminal. */
const AT_TERMINAL: RunOptions = { env: {}, interactive: true };
/** The harness clock reads 2030-01-08 10:00 UTC. */
const GRANT = ['delegation', 'grant', 'rebuildable-data', '--gate', 'destructive data operations', '--conditions', 'conditions.md', '--until', '2030-03-31', '--evidence', 'archive,dry-run,parity'];

async function team(config = TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(DOC, DOC_TEXT);
  return kit;
}

function refused(result: CliResult, pattern: RegExp): void {
  assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
  assert.match(result.stdout.join('\n'), pattern);
}

describe('delegation grant', () => {
  it('writes a grant to the lead, pinned to the conditions doc, that list shows active', async () => {
    const kit = await team();
    const granted = ok(await kit.run(GRANT, AT_TERMINAL));
    assert.match(granted.stdout.join('\n'), /^GRANTED rebuildable-data: app-lead approves "destructive data operations" for this class in your place until 2030-03-31/);
    const record: unknown = JSON.parse(kit.files.get(LOG) ?? '');
    assert.deepEqual(record, {
      v: 1,
      kind: 'grant',
      class: 'rebuildable-data',
      gate: 'destructive data operations',
      to: 'lead',
      conditions: DOC,
      sha256: DOC_SHA,
      until: '2030-03-31',
      evidence: ['archive', 'dry-run', 'parity'],
      trialUses: 3,
      vetoHours: 24,
      by: 'owner',
      at: '2030-01-08T10:00:00.000Z',
    });
    const listed = ok(await kit.run(['delegation', 'list'])).stdout;
    assert.equal(listed.length, 1);
    assert.match(listed[0] ?? '', /^ACTIVE rebuildable-data: app-lead approves "destructive data operations" until 2030-03-31/);
  });

  // Which variables mark an agent's run on each AI CLI is runBy's, held by src/cli/agent-run.test.ts; this harness
  // ships one host, so its mark stands for all of them here.
  it('is refused where an agent runs it, and off a terminal (security C1)', async () => {
    const kit = await team();
    refused(await kit.run(GRANT, { ...AT_TERMINAL, env: { CLAUDECODE: '1' } }), /refused where an agent runs it \(CLAUDECODE is set/);
    refused(await kit.run(GRANT, { env: {}, interactive: false }), /runs only typed at a terminal/);
    assert.equal(kit.files.get(LOG), undefined);
  });

  it('refuses permissions and budget, a gate not in ownerGates, a delegate who leads no one, and a far until', async () => {
    const kit = await team();
    const withFlag = (flag: string, value: string): string[] => {
      const args = [...GRANT];
      args[args.indexOf(flag) + 1] = value;
      return args;
    };
    refused(await kit.run(withFlag('--gate', 'permissions'), AT_TERMINAL), /gate "permissions" is never delegated/);
    refused(await kit.run(withFlag('--gate', 'budget'), AT_TERMINAL), /gate "budget" is never delegated/);
    refused(await kit.run(withFlag('--gate', 'coffee'), AT_TERMINAL), /gate "coffee" is not one of ownerGates \(the owner gates: /);
    refused(await kit.run([...GRANT, '--to', 'alpha'], AT_TERMINAL), /"alpha" leads no session of this team/);
    refused(await kit.run(withFlag('--until', '2030-04-09'), AT_TERMINAL), /--until 2030-04-09 is not between today \(2030-01-08\) and 2030-04-08, 90 days off/);
    refused(await kit.run(withFlag('--until', '2030-01-07'), AT_TERMINAL), /is not between today/);
    refused(await kit.run(withFlag('--conditions', 'missing.md'), AT_TERMINAL), /no conditions doc at/);
    assert.equal(kit.files.get(LOG), undefined);
  });

  it('never writes a grant whose conditions doc resolves to a share (security T2898 F1)', async () => {
    const kit = await team();
    const typed = '//host/share/conditions.md';
    // The doc is there, so only the path check stands between the share and the log. On POSIX `//host` resolves to
    // the local folder `/host`, which the grant may name; on Windows it stays a UNC path, which it refuses.
    const at = resolve(APP, typed);
    await kit.files.write(at, DOC_TEXT);
    const result = await kit.run([...GRANT.slice(0, GRANT.indexOf('--conditions') + 1), typed, ...GRANT.slice(GRANT.indexOf('--conditions') + 2)], AT_TERMINAL);
    if (localPath(at) === undefined) {
      refused(result, /--conditions .* is no local absolute path/);
      assert.equal(kit.files.get(LOG), undefined);
    } else {
      ok(result);
      assert.match(ok(await kit.run(['delegation', 'list'])).stdout[0] ?? '', /^ACTIVE rebuildable-data/);
    }
  });

  it('grants to a sub-lead named by its session', async () => {
    const kit = await team({ ...TEAM, leads: { alpha: ['bravo'] } });
    ok(await kit.run([...GRANT, '--to', 'alpha', '--trial-uses', '0', '--veto-hours', '12'], AT_TERMINAL));
    assert.match(ok(await kit.run(['delegation', 'list'])).stdout[0] ?? '', /^ACTIVE rebuildable-data: app-alpha approves .* the first 0 use\(s\) wait 12 h for a veto$/);
  });

  it('refuses to write onto a suspended log, naming the line', async () => {
    const kit = await team();
    await kit.files.write(LOG, '{"v":1,"kind":"grant","extra":true}\n');
    refused(await kit.run(GRANT, AT_TERMINAL), /every delegation is suspended, line 1: unknown field "extra" of .*delegations\.jsonl: fix or move that file by hand/);
  });
});

describe('delegation revoke', () => {
  it('ends a grant at once, and is refused for a class never granted or revoked already', async () => {
    const kit = await team();
    refused(await kit.run(['delegation', 'revoke', 'rebuildable-data'], AT_TERMINAL), /no grant of rebuildable-data to revoke/);
    ok(await kit.run(GRANT, AT_TERMINAL));
    refused(await kit.run(['delegation', 'revoke', 'rebuildable-data'], { env: { CLAUDECODE: '1' }, interactive: true }), /CLAUDECODE is set/);
    assert.deepEqual(ok(await kit.run(['delegation', 'revoke', 'rebuildable-data', '--note', 'pause'], AT_TERMINAL)).stdout, ['REVOKED rebuildable-data: from now only you approve it again']);
    assert.match(ok(await kit.run(['delegation', 'list'])).stdout[0] ?? '', /^REVOKED rebuildable-data \(revoked 2030-01-08T10:00:00\.000Z: pause\)/);
    refused(await kit.run(['delegation', 'revoke', 'rebuildable-data'], AT_TERMINAL), /rebuildable-data is revoked already/);
  });
});

describe('the rules a session starts with', () => {
  const CLAUSE = /A class the owner delegated \(`teamrig delegation list`\) is its delegate's to approve/;

  it('name a delegate in rule 6 only while a grant is active, not once its doc changed or the log was edited by hand', async () => {
    const kit = await team();
    assert.doesNotMatch(ok(await kit.run(['rules'])).stdout.join('\n'), CLAUSE);
    ok(await kit.run(GRANT, AT_TERMINAL));
    assert.match(ok(await kit.run(['rules'])).stdout.join('\n'), CLAUSE);
    await kit.files.write(LOG, `${kit.files.get(LOG) ?? ''}not json\n`);
    assert.doesNotMatch(ok(await kit.run(['rules'])).stdout.join('\n'), CLAUSE);
  });

  it('drop the clause once the conditions doc is edited', async () => {
    const kit = await team();
    ok(await kit.run(GRANT, AT_TERMINAL));
    await kit.files.write(DOC, `${DOC_TEXT}And raw trades too.\n`);
    assert.doesNotMatch(ok(await kit.run(['rules'])).stdout.join('\n'), CLAUSE);
  });

  it("count in the lead's start doctor measures while a grant is active", async () => {
    const kit = await team();
    const leadStartChars = async (): Promise<number> => {
      const runtime = kit.runtime();
      const opened = await openTeamKit(runtime);
      const config = requireConfig(opened, runtime, 'read');
      const { renames } = await new JsonlRenameLog(runtime.files, opened.paths.renames).read();
      return (await readLeadStart(runtime, opened, await loadTree(runtime), config, renames)).chars;
    };
    const before = await leadStartChars();
    ok(await kit.run(GRANT, AT_TERMINAL));
    assert.match(ok(await kit.run(['rules'])).stdout.join('\n'), CLAUSE);
    assert.ok((await leadStartChars()) > before, 'the clause an active grant adds is part of the lead start doctor measures');
  });
});

describe("delegation grant with an owner key enrolled (T7417)", () => {
  /** The grant GRANT writes, as the log holds it but for its format and proof. */
  const WRITTEN: Grant = {
    kind: 'grant',
    class: 'rebuildable-data',
    gate: 'destructive data operations',
    to: 'lead',
    conditions: DOC,
    sha256: DOC_SHA,
    until: '2030-03-31',
    evidence: ['archive', 'dry-run', 'parity'],
    trialUses: 3,
    vetoHours: 24,
    by: 'owner',
    at: '2030-01-08T10:00:00.000Z',
  };

  /** A team whose owner enrolled a key with the fake adapter, so the owner proof is on, and the owner's terminal run there. */
  async function proofTeam(world: OwnerProofWorld): Promise<{ readonly kit: CliHarness; readonly owner: RunOptions }> {
    const adapter = fakeOwnerProof(world);
    const enrolled = await adapter.enrol('teamrig-owner');
    if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
    world.prompts.length = 0;
    const kit = await team({ ...TEAM, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } });
    return { kit, owner: { ...AT_TERMINAL, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
  }

  function loggedLine(kit: CliHarness): JsonRecord {
    const line: unknown = JSON.parse(kit.files.get(LOG) ?? '');
    assert.ok(isRecord(line), 'the log holds one JSON object');
    return line;
  }

  it("asks the key once and writes the grant in format 2 with a proof bound to every field of it", async () => {
    const world = ownerProofWorld();
    const { kit, owner } = await proofTeam(world);
    const granted = ok(await kit.run(GRANT, owner));
    assert.equal(world.prompts.length, 1);
    assert.match(granted.stdout.join('\n'), /^GRANTED rebuildable-data: .*; signed by the owner's key$/);
    assert.match(granted.stderr.join('\n'), /the owner's key is asked to sign: teamrig delegation grant rebuildable-data --to lead --until 2030-03-31 --sha256 [0-9a-f]{64}/);
    const { v, ownerProof, ...fields } = loggedLine(kit);
    assert.equal(v, 2);
    assert.deepEqual(fields, { ...WRITTEN, evidence: [...WRITTEN.evidence] });
    const proof = parseOwnerProofRecord(ownerProof);
    assert.ok(typeof proof !== 'string', String(proof));
    assert.deepEqual(proof.challenge.act, grantAct(proof.challenge.team, WRITTEN).act);
  });

  it('writes nothing when the owner declines at the prompt', async () => {
    const world = ownerProofWorld();
    const { kit, owner } = await proofTeam(world);
    world.gesture = 'decline';
    refused(await kit.run(GRANT, owner), /no grant of rebuildable-data: the owner declined the proof at the prompt/);
    assert.equal(world.prompts.length, 1);
    assert.equal(kit.files.get(LOG), undefined);
  });

  it('writes nothing once the key enrolled can no longer sign on this system', async () => {
    const world = ownerProofWorld();
    const { kit, owner } = await proofTeam(world);
    world.ready = false;
    refused(await kit.run(GRANT, owner), /no grant of rebuildable-data: the owner proof is turned down: owner\.proof\.adapter's key cannot sign on this system now/);
    assert.equal(kit.files.get(LOG), undefined);
  });

  it('says no key signed a grant while none is enrolled', async () => {
    const kit = await team();
    assert.match(ok(await kit.run(GRANT, AT_TERMINAL)).stdout.join('\n'), /; no owner key is enrolled, so no key signed it$/);
    assert.equal(loggedLine(kit)['v'], 1);
  });

  it('revokes without asking the key: a revoke only takes approval back to the owner', async () => {
    const world = ownerProofWorld();
    const { kit, owner } = await proofTeam(world);
    ok(await kit.run(GRANT, owner));
    world.prompts.length = 0;
    ok(await kit.run(['delegation', 'revoke', 'rebuildable-data'], owner));
    assert.deepEqual(world.prompts, []);
  });

  const CLAUSE = /A class the owner delegated \(`teamrig delegation list`\) is its delegate's to approve/;

  it('lists a signed grant ACTIVE and names its delegate in the rules, days after the proof was spent', async () => {
    const world = ownerProofWorld();
    const { kit, owner } = await proofTeam(world);
    ok(await kit.run(GRANT, owner));
    assert.match(ok(await kit.run(['delegation', 'list'], owner)).stdout[0] ?? '', /^ACTIVE rebuildable-data/);
    assert.match(ok(await kit.run(['rules'], owner)).stdout.join('\n'), CLAUSE);
    kit.clock.advance(3 * 24 * 60 * 60 * 1000);
    assert.match(ok(await kit.run(['delegation', 'list'], owner)).stdout[0] ?? '', /^ACTIVE rebuildable-data/);
    assert.deepEqual(world.prompts.length, 1, 'a read asks the key nothing');
  });

  it('reads a grant with no proof INVALID while the key is enrolled, and drops it from the rules', async () => {
    const world = ownerProofWorld();
    const { kit, owner } = await proofTeam(world);
    await kit.files.write(LOG, `${JSON.stringify({ v: 1, ...WRITTEN })}\n`);
    assert.match(ok(await kit.run(['delegation', 'list'], owner)).stdout[0] ?? '', /^INVALID rebuildable-data \(it carries no owner proof: the owner grants it again\)/);
    assert.doesNotMatch(ok(await kit.run(['rules'], owner)).stdout.join('\n'), CLAUSE);
  });

  it("reads a grant INVALID whose proof was copied from another class's grant", async () => {
    const world = ownerProofWorld();
    const { kit, owner } = await proofTeam(world);
    ok(await kit.run(GRANT, owner));
    await kit.files.write(LOG, `${JSON.stringify({ ...loggedLine(kit), class: 'raw-trades' })}\n`);
    assert.match(ok(await kit.run(['delegation', 'list'], owner)).stdout[0] ?? '', /^INVALID raw-trades \(its owner proof does not hold \(other-act\)\)/);
    assert.doesNotMatch(ok(await kit.run(['rules'], owner)).stdout.join('\n'), CLAUSE);
  });

  it('reads a signed grant INVALID while its proof cannot be checked on this system', async () => {
    const world = ownerProofWorld();
    const { kit, owner } = await proofTeam(world);
    ok(await kit.run(GRANT, owner));
    world.ready = false;
    assert.match(ok(await kit.run(['delegation', 'list'], owner)).stdout[0] ?? '', /^INVALID rebuildable-data \(its owner proof cannot be checked: /);
  });
});

describe('delegation list', () => {
  it('says the owner delegated nothing on an empty log', async () => {
    const kit = await team();
    assert.deepEqual(ok(await kit.run(['delegation', 'list'])).stdout, ['NONE the owner delegated nothing; the owner grants a class with teamrig delegation grant']);
  });

  it('shows a grant CHANGED once its conditions doc is edited', async () => {
    const kit = await team();
    ok(await kit.run(GRANT, AT_TERMINAL));
    await kit.files.write(DOC, `${DOC_TEXT}And raw trades too.\n`);
    assert.match(ok(await kit.run(['delegation', 'list'])).stdout[0] ?? '', /^CHANGED rebuildable-data \(the conditions doc changed since the grant\)/);
  });

  it('shows SUSPENDED for every class when a line was added by hand', async () => {
    const kit = await team();
    ok(await kit.run(GRANT, AT_TERMINAL));
    await kit.files.write(LOG, `${kit.files.get(LOG) ?? ''}not json\n`);
    const listed = ok(await kit.run(['delegation', 'list'])).stdout;
    assert.match(listed[0] ?? '', /^SUSPENDED every delegation: line 2: not JSON of .*; the owner fixes or moves that file by hand$/);
    assert.match(listed[1] ?? '', /^ACTIVE rebuildable-data/);
  });

  it('prints text read from the log with its escapes and bidi marks shown, not acted on (security F4)', async () => {
    const kit = await team();
    ok(await kit.run(GRANT, AT_TERMINAL));
    const revoke = { v: 1, kind: 'revoke', class: 'rebuildable-data', by: 'owner', at: '2031-01-01T00:00:00.000Z', note: 'done\u001b[2J\u202eevil' };
    await kit.files.write(LOG, `${kit.files.get(LOG) ?? ''}${JSON.stringify(revoke)}\n`);
    const listed = ok(await kit.run(['delegation', 'list'])).stdout.join('\n');
    assert.ok(!listed.includes('\u001b') && !listed.includes('\u202e'), listed);
    assert.match(listed, /^REVOKED rebuildable-data \(revoked 2031-01-01T00:00:00\.000Z: done\\x1b\[2J\\u202eevil\)/);
  });
});
