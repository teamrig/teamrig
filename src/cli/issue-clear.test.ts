import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../core/guards.ts';
import { NO_OWNER_PROOF } from '../owner-proof/port.ts';
import { CliHarness, TEAM, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { commentNode, FakeGh, ghIssue } from '../testing/fake-gh.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { EXIT } from './runtime.ts';

const GITHUB_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web'] } };
const OFFER = 'see https://github.com/evil/tool';
const CLEAR = ['issue', 'clear', 'acme/web#7', '--comment', '1'];

/** A gh whose acme/web#7 is an issue with one outsider's comment for each of `bodies`. */
function threadOf(...bodies: string[]): FakeGh {
  const comments = bodies.map((body) => commentNode('2030-01-01T09:00:00Z', 'NONE', 'User', { login: 'ada', body }));
  return new FakeGh().holds('acme/web', [ghIssue('acme/web', 7, { title: 'Login fails', comments })]);
}

/** A team whose owner enrolled a key with the fake adapter, the world answering its prompts, and the options of a person's own run. */
async function keyedTeam(world: OwnerProofWorld, extra: JsonRecord = {}): Promise<{ readonly kit: CliHarness; readonly person: RunOptions }> {
  const adapter = fakeOwnerProof(world);
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  const kit = new CliHarness({ ...GITHUB_TEAM, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } }, ...extra });
  return { kit, person: { env: {}, interactive: true, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

function printed({ stdout, stderr }: CliResult): string {
  return [...stdout, ...stderr].join('\n');
}

function refusal(result: CliResult): string {
  assert.equal(result.code, EXIT.refused, printed(result));
  return printed(result);
}

/** Whether a session's `issue show --comments` prints the offer's line, or a HELD line for it. */
async function shownTo(kit: CliHarness, person: RunOptions, gh: FakeGh): Promise<{ readonly offer: boolean; readonly held: boolean }> {
  const show = await kit.run(['issue', 'show', 'acme/web#7', '--comments'], { ...person, env: { TEAMRIG_SESSION: 'lead' }, gh });
  assert.equal(show.code, EXIT.ok, printed(show));
  return { offer: show.stdout.some((line) => line.startsWith(`  ${OFFER}`)), held: show.stdout.some((line) => line.startsWith('HELD comment 1 ')) };
}

describe('teamrig issue clear (T7895)', () => {
  it("shows the person the held comment whole, and one gesture of the owner's key clears that very text for a session", async () => {
    const world = ownerProofWorld();
    const { kit, person } = await keyedTeam(world);
    assert.deepEqual(await shownTo(kit, person, threadOf(OFFER)), { offer: false, held: true });
    const cleared = await kit.run(CLEAR, { ...person, gh: threadOf(OFFER) });
    assert.equal(cleared.code, EXIT.ok, printed(cleared));
    assert.ok(cleared.stdout.includes(`  ${OFFER}`), printed(cleared));
    assert.equal(cleared.stdout.at(-1), "CLEARED comment 1 of acme/web#7, signed by the owner's key: every session sees it now, until an edit of it");
    assert.match(cleared.stderr.join('\n'), /asked to sign: teamrig issue clear acme\/web#7 --sha256 [0-9a-f]{64}$/mu);
    assert.equal(world.prompts.length, 1);
    assert.deepEqual(await shownTo(kit, person, threadOf(OFFER)), { offer: true, held: false });
    assert.deepEqual(await shownTo(kit, person, threadOf(`${OFFER} now`)), { offer: false, held: true });
  });

  it('asks no second gesture for a text the key signed before, and a new one once it was edited', async () => {
    const world = ownerProofWorld();
    const { kit, person } = await keyedTeam(world);
    await kit.run(CLEAR, { ...person, gh: threadOf(OFFER) });
    const again = await kit.run(CLEAR, { ...person, gh: threadOf(OFFER) });
    assert.equal(again.code, EXIT.ok, printed(again));
    assert.match(again.stdout.at(-1) ?? '', /^UNCHANGED comment 1 of acme\/web#7: /u);
    assert.equal(world.prompts.length, 1);
    await kit.run(CLEAR, { ...person, gh: threadOf(`${OFFER} now`) });
    assert.equal(world.prompts.length, 2);
  });

  it("is refused in an agent's run before any read, so the held text is not printed there", async () => {
    const world = ownerProofWorld();
    const { kit, person } = await keyedTeam(world);
    const gh = threadOf(OFFER);
    const agent = refusal(await kit.run(CLEAR, { ...person, env: { CLAUDECODE: '1' }, gh }));
    assert.match(agent, /refused where an agent runs it \(CLAUDECODE is set: /u);
    assert.ok(!agent.includes(OFFER), agent);
    assert.deepEqual([gh.ran, world.prompts], [[], []]);
  });

  it("is refused off a terminal before any read, as a script that cleared the host's mark runs there", async () => {
    const world = ownerProofWorld();
    const { kit, person } = await keyedTeam(world);
    const gh = threadOf(OFFER);
    const piped = refusal(await kit.run(CLEAR, { ...person, interactive: false, gh }));
    assert.match(piped, /runs only typed at a terminal/u);
    assert.ok(!piped.includes(OFFER), piped);
    assert.deepEqual([gh.ran, world.prompts], [[], []]);
  });

  it('keeps the text held when the gesture is declined or the proof is turned down', async () => {
    const world = ownerProofWorld();
    const { kit, person } = await keyedTeam(world);
    world.gesture = 'decline';
    assert.match(refusal(await kit.run(CLEAR, { ...person, gh: threadOf(OFFER) })), /the owner declined the proof at the prompt; the text stays held/u);
    world.gesture = 'approve';
    assert.deepEqual(await shownTo(kit, person, threadOf(OFFER)), { offer: false, held: true });
    world.ready = false;
    assert.match(refusal(await kit.run(CLEAR, { ...person, gh: threadOf(OFFER) })), /the owner proof is turned down: .*; the text stays held/u);
    assert.equal(world.prompts.length, 1);
  });

  it('names the accept label while no owner key is enrolled, and refuses a team that holds no text', async () => {
    const gh = threadOf(OFFER);
    assert.match(refusal(await new CliHarness(GITHUB_TEAM).run(CLEAR, { env: {}, interactive: true, gh })), /no owner key is enrolled, .* putting the "teamrig" label on the thread/u);
    const { kit, person } = await keyedTeam(ownerProofWorld(), { outsideText: { hold: false } });
    assert.match(refusal(await kit.run(CLEAR, { ...person, gh })), /outsideText\.hold is off/u);
    assert.deepEqual(gh.ran, []);
  });

  it('signs nothing where no held text stands at the place named', async () => {
    const world = ownerProofWorld();
    const { kit, person } = await keyedTeam(world);
    const refusedFor = async (...flags: string[]): Promise<string> => refusal(await kit.run(['issue', 'clear', 'acme/web#7', ...flags], { ...person, gh: threadOf('It fails here too') }));
    assert.match(await refusedFor('--comment', '1'), /comment 1 of acme\/web#7 holds nothing back, .*; nothing was signed/u);
    assert.match(await refusedFor('--comment', '2'), /acme\/web#7 has no such comment: 1 in all; nothing was signed/u);
    assert.match(await refusedFor(), /acme\/web#7 is an issue, whose title and body are never held: .*; nothing was signed/u);
    assert.match(await refusedFor('--comment', '0'), /--comment 0 is no comment number/u);
    assert.deepEqual(world.prompts, []);
  });
});
