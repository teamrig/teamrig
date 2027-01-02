import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { cardDigest } from '../register/card-digest.ts';
import { readEvents } from '../register/snapshot.ts';
import { formatConfig } from '../config/load.ts';
import { APP, CLAUDE_SESSION, CliHarness, CONFIG_PATH, EVENTS_PATH, TEAM, TEAM_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { ok } from '../testing/hired-team.ts';
import { NO_MARK_HOST, NO_SESSION_HOST } from '../testing/host.ts';
import { teamEventsOf, teamHomeOf, teamInboxOf, treeHarness } from '../testing/team-tree.ts';
import { WakeAsks } from '../wake/asks.ts';
import { TEST_CARD, TEST_CARD_FLAGS, TEST_OWNER_CARD, TEST_OWNER_CARD_FLAGS } from '../testing/card.ts';
import { fakeOwnerProof, ownerProofWorld, type OwnerProofWorld } from '../testing/fake-owner-proof.ts';
import { NO_OWNER_PROOF } from '../owner-proof/port.ts';
import { ownerDecideLine, ownerLaterLine, ownerNextLeadLine, ownerNextLine, ownerNoteLine } from './commands/owner.ts';
import { EXIT } from './runtime.ts';

const ASKS = join(TEAM_HOME, 'state', 'wake-asks');

/** A team whose alpha holds T1 (open) and T2 (open, pinned by the lead), and whose lead holds T3. */
async function team(): Promise<CliHarness> {
  const kit = new CliHarness();
  ok(await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']));
  ok(await kit.run(['add', '--title', 'Fix the hook', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']));
  ok(await kit.run(['add', '--title', 'Plan the week', '--description', 'what and why', '--priority', 'p2', '--session', 'lead']));
  ok(await kit.run(['update', 'T2', '--pin', '--session', 'lead']));
  return kit;
}

/** The inbox lines `session` has, as `inbox read` prints them. */
async function inboxOf(kit: CliHarness, session: string): Promise<string[]> {
  return ok(await kit.run(['inbox', 'read', '--session', session])).stdout.filter((line) => line.startsWith('- '));
}

/** The wake asks waiting for `session`'s tab, as [from, text]. */
async function asksOf(kit: CliHarness, session: string, folder = ASKS): Promise<(string | undefined)[][]> {
  return (await new WakeAsks(kit.files, folder).read(session)).map((stored) => [stored.ask?.from, stored.ask?.text]);
}

/** The last event of the register at `path`, as [by, type, note]. */
function lastEventOf(kit: CliHarness, path = EVENTS_PATH): (string | null | undefined)[] {
  const event = readEvents(kit.files.get(path) ?? '').events.at(-1);
  return [event?.by, event?.type, event?.type === 'update' ? event.note : undefined];
}

/** A refusal prints `REFUSED <why>` and exits 2. */
function assertRefused(result: CliResult, reason: RegExp): void {
  assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
  assert.match(result.stdout.join('\n'), reason);
}

describe('teamrig owner note (T1298)', () => {
  it("keeps the Note in the task's history as the owner's and tells the session with no wake on an open task", async () => {
    const kit = await team();
    const result = ok(await kit.run(['owner', 'note', 'T1', '--text', ' drop it if nothing needs it ']));
    assert.deepEqual(result.stdout, ['NOTED T1 open, p2, owner alpha, from alpha | Ship the CLI']);
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'drop it if nothing needs it']);
    const line = ownerNoteLine('owner', 'T1', 'drop it if nothing needs it');
    assert.deepEqual(result.stderr, [`NOTE alpha has an inbox line: ${line}`]);
    assert.deepEqual(await inboxOf(kit, 'alpha'), [`- 2030-01-08 10:00 UTC owner: ${line}`]);
    assert.deepEqual(await asksOf(kit, 'alpha'), []);
    assert.deepEqual(await inboxOf(kit, 'lead'), []);
  });

  it('wakes the session when the task is in progress', async () => {
    const kit = await team();
    ok(await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']));
    const result = ok(await kit.run(['owner', 'note', 'T1', '--text', 'the demo is at noon']));
    const line = ownerNoteLine('owner', 'T1', 'the demo is at noon');
    assert.deepEqual(result.stderr, [`NOTE alpha has an inbox line that wakes its idle tab: ${line}`]);
    assert.deepEqual(await asksOf(kit, 'alpha'), [['owner', line]]);
    assert.deepEqual(await inboxOf(kit, 'alpha'), [`- 2030-01-08 10:00 UTC owner: ${line}`]);
  });

  it('refuses a dropped task, a blank Note and a --session naming no session, telling nobody', async () => {
    const kit = await team();
    ok(await kit.run(['set', 'T1', '--status', 'dropped', '--note', 'not needed', '--session', 'alpha']));
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(await kit.run(['owner', 'note', 'T1', '--text', 'why?']), /^REFUSED T1 is dropped/);
    assertRefused(await kit.run(['owner', 'note', 'T2', '--text', '  ']), /^REFUSED a Note needs --text: what owner tells alpha/);
    assertRefused(await kit.run(['owner', 'note', 'T2']), /^REFUSED a Note needs --text: what owner tells alpha/);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    // Every command reads --session (#654); one that writes as the owner checks it names a session and ignores it.
    assertRefused(await kit.run(['owner', 'note', 'T2', '--text', 'x', '--session', 'nobody']), /^REFUSED --session nobody names no session of team app/);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual(await inboxOf(kit, 'alpha'), []);
  });
});

describe('teamrig owner next (T1298)', () => {
  it("pins the task as the owner's, moves the session's earlier pin, wakes the session and tells the lead without a wake", async () => {
    const kit = await team();
    const result = ok(await kit.run(['owner', 'next', 'T1']));
    assert.deepEqual(result.stdout, ['NEXT T1 open, p2, pinned, owner alpha, from alpha | Ship the CLI']);
    const events = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.slice(-2);
    assert.deepEqual(
      events.map((event) => [event.by, event.id, event.type === 'update' ? event.changes.pin : undefined]),
      [
        ['owner', 'T2', null],
        ['owner', 'T1', 'owner'],
      ],
    );
    const task = { id: 'T1', owner: 'alpha', title: 'Ship the CLI' };
    const wake = ownerNextLine('owner', 'T1');
    const told = ownerNextLeadLine('owner', task, { task: (id) => id, session: (id) => id });
    assert.deepEqual(result.stderr, [`NOTE alpha has an inbox line that wakes its idle tab: ${wake}`, `NOTE lead has an inbox line: ${told}`]);
    assert.deepEqual(await asksOf(kit, 'alpha'), [['owner', wake]]);
    assert.deepEqual(await inboxOf(kit, 'lead'), [`- 2030-01-08 10:00 UTC owner: ${told}`]);
    assert.deepEqual(await asksOf(kit, 'lead'), []);
  });

  it("sends the lead's own task no second line", async () => {
    const kit = await team();
    const result = ok(await kit.run(['owner', 'next', 'T3']));
    assert.deepEqual(result.stderr, [`NOTE lead has an inbox line that wakes its idle tab: ${ownerNextLine('owner', 'T3')}`]);
    assert.equal((await inboxOf(kit, 'lead')).length, 1);
  });

  it('previews what it would do, naming the pin it moves, and writes nothing', async () => {
    const kit = await team();
    const before = kit.files.get(EVENTS_PATH);
    const result = ok(await kit.run(['owner', 'next', 'T1', '--preview']));
    assert.deepEqual(result.stdout, ["PREVIEW owner next T1: goes to the top of alpha's list (the earlier pin on T2 moves down), alpha is woken, the lead (lead) is told; nothing written"]);
    const own = ok(await kit.run(['owner', 'next', 'T3', '--preview']));
    assert.deepEqual(own.stdout, ["PREVIEW owner next T3: goes to the top of lead's list, lead is woken; nothing written"]);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual([...(await inboxOf(kit, 'alpha')), ...(await inboxOf(kit, 'lead'))], []);
    assert.deepEqual(await asksOf(kit, 'alpha'), []);
  });

  it('refuses an in-progress task, a dropped one and one the owner put next already, in the preview too', async () => {
    const kit = await team();
    ok(await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']));
    ok(await kit.run(['set', 'T3', '--status', 'dropped', '--note', 'not needed', '--session', 'lead']));
    ok(await kit.run(['owner', 'next', 'T2']));
    for (const preview of [[], ['--preview']]) {
      assertRefused(await kit.run(['owner', 'next', 'T1', ...preview]), /^REFUSED T1 is in progress: alpha has it in hand already/);
      assertRefused(await kit.run(['owner', 'next', 'T3', ...preview]), /^REFUSED T3 is dropped: only a task still to finish goes next/);
      assertRefused(await kit.run(['owner', 'next', 'T2', ...preview]), /^REFUSED T2 is next already: owner put it there; a Note tells alpha more/);
    }
  });
});

/** `team()` with T1 waiting on the owner's decision (TEST_OWNER_CARD's two options) and T3 on the owner's approval. */
async function cards(): Promise<CliHarness> {
  const kit = await team();
  ok(await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']));
  ok(await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'decision:owner', '--note', 'pricing', ...TEST_OWNER_CARD_FLAGS, '--session', 'alpha']));
  ok(await kit.run(['set', 'T3', '--status', 'in-progress', '--session', 'lead']));
  ok(await kit.run(['set', 'T3', '--status', 'waiting', '--waits', 'approval:owner', '--note', 'the plan', ...TEST_CARD_FLAGS, '--session', 'lead']));
  return kit;
}

/** The task as `show` prints its first line. */
async function showOf(kit: CliHarness, id: string): Promise<string> {
  return ok(await kit.run(['show', id])).stdout[0] ?? '';
}

describe('teamrig owner decide (T4078)', () => {
  it("records the option chosen as the owner's Decided, ends the wait on the owner and wakes the session", async () => {
    const kit = await cards();
    const result = ok(await kit.run(['owner', 'decide', 'T1', '--option', '2']));
    assert.deepEqual(result.stdout, [
      'DECIDED T1 waiting, p2, owner alpha, from alpha | Ship the CLI (waiting: owner decided, by owner; pricing)',
    ]);
    const answer = `chose option 2 of 2: ${TEST_CARD.options[1]}`;
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', answer]);
    const line = ownerDecideLine('owner', 'T1', answer);
    assert.deepEqual(result.stderr, [`NOTE alpha has an inbox line that wakes its idle tab: ${line}`]);
    assert.deepEqual(await asksOf(kit, 'alpha'), [['owner', line]]);
    assert.doesNotMatch(await showOf(kit, 'T1'), /decision:owner/);
    assertRefused(await kit.run(['owner', 'decide', 'T1', '--option', '1']), /^REFUSED T1 waits on no decision or approval of owner: only such a card is answered/);
  });

  it("ends the open daily meeting by itself with the owner's answer to its last card, a decide or a later (T6995)", async () => {
    const kit = await cards();
    ok(await kit.run(['meeting', 'start', '--session', 'lead']));
    const first = ok(await kit.run(['owner', 'decide', 'T1', '--option', '2']));
    assert.equal(first.stdout.length, 1, 'T3 is still open, so the meeting goes on');
    const last = ok(await kit.run(['owner', 'later', 'T3', '--until', 'tomorrow']));
    assert.equal(last.stdout[1], 'MEETING every card asked has an answer, so it ends by itself');
    assert.match(last.stdout[2] ?? '', /^MEETING ended /);
    assertRefused(await kit.run(['meeting', 'end', '--session', 'lead']), /^REFUSED no meeting is open/);
  });

  it('records yes or no to an approval', async () => {
    const kit = await cards();
    ok(await kit.run(['owner', 'decide', 'T3', '--approve']));
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'approved']);
    assert.deepEqual(await asksOf(kit, 'lead'), [['owner', ownerDecideLine('owner', 'T3', 'approved')]]);
    const other = await cards();
    ok(await other.run(['owner', 'decide', 'T3', '--decline']));
    assert.deepEqual(lastEventOf(other), ['owner', 'update', 'declined']);
  });

  it('refuses an option the card lacks, yes or no to a decision, an option to an approval and a task on no owner wait, writing nothing', async () => {
    const kit = await cards();
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(await kit.run(['owner', 'decide', 'T1', '--option', '3']), /^REFUSED T1's card has options 1 to 2, not 3$/);
    assertRefused(await kit.run(['owner', 'decide', 'T1', '--option', '0']), /^REFUSED T1's card has options 1 to 2, not 0$/);
    assertRefused(await kit.run(['owner', 'decide', 'T1', '--approve']), /^REFUSED T1 waits on owner's decision, not an approval: answer it with --option <n>$/);
    assertRefused(await kit.run(['owner', 'decide', 'T3', '--option', '1']), /^REFUSED T3 waits on owner's approval, not a decision: answer it with --approve or --decline$/);
    assertRefused(await kit.run(['owner', 'decide', 'T2', '--approve']), /^REFUSED T2 waits on no decision or approval of owner/);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual(await asksOf(kit, 'alpha'), []);
  });

  it('takes exactly one answer, an option by its number', async () => {
    const kit = await cards();
    for (const answer of [[], ['--approve', '--decline'], ['--option', '1', '--approve'], ['--option', 'two'], ['--option', '-1']]) {
      assert.equal((await kit.run(['owner', 'decide', 'T1', ...answer])).code, EXIT.usage, answer.join(' '));
    }
  });
});

describe('teamrig owner decide --read (#1517)', () => {
  it('binds the answer to the card read, refusing a digest the card no longer has and a bad one, writing nothing', async () => {
    const kit = await cards();
    const before = kit.files.get(EVENTS_PATH);
    const old = cardDigest({ ...TEST_OWNER_CARD, recommend: 'Pro, the bigger launch' });
    assertRefused(
      await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', old]),
      /^REFUSED --read [0-9a-f]{8} is not T1's card as it stands \(now [0-9a-f]{8}\): its question, options or recommendation changed since it was read/,
    );
    assert.equal((await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', 'abc'])).code, EXIT.usage);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual(await asksOf(kit, 'alpha'), []);
    ok(await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', cardDigest(TEST_OWNER_CARD)]));
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', `chose option 2 of 2: ${TEST_CARD.options[1]}`]);
  });
});

/** T3 of `cards()` asked again as an approval of commit `sha`, its question, options and recommendation unchanged. */
async function askApprovalOf(kit: CliHarness, sha: string): Promise<void> {
  ok(await kit.run(['set', 'T3', '--status', 'waiting', '--waits', 'approval:owner', '--note', 'the commit', ...TEST_CARD_FLAGS, '--commit', sha, '--session', 'lead']));
}

describe('teamrig owner decide --commit (T7742)', () => {
  const seen = 'a'.repeat(40);
  const later = 'b'.repeat(40);

  it('refuses an approve sent for a commit once the card was asked again for another, and takes the one it names', async () => {
    const kit = await cards();
    await askApprovalOf(kit, seen);
    await askApprovalOf(kit, later);
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(
      await kit.run(['owner', 'decide', 'T3', '--approve', '--read', cardDigest(TEST_CARD), '--commit', seen]),
      new RegExp(`^REFUSED --commit ${seen} is not the commit T3's card asks to approve \\(now ${later}\\)`),
    );
    assert.equal(kit.files.get(EVENTS_PATH), before);
    ok(await kit.run(['owner', 'decide', 'T3', '--approve', '--commit', later.toUpperCase()]));
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'approved']);
  });

  it('takes only a full sha', async () => {
    const kit = await cards();
    assert.equal((await kit.run(['owner', 'decide', 'T3', '--approve', '--commit', seen.slice(0, 12)])).code, EXIT.usage);
  });
});

describe('teamrig owner decide: a security card needs its current verdict (#1517)', () => {
  it('refuses a card whose gate became a security gate while it sat on the owner, writing nothing', async () => {
    const kit = await cards();
    // budget is no security gate by default, so the card reached the owner with no verdict; the team then names it one.
    await kit.files.write(CONFIG_PATH, formatConfig({ ...TEAM, securityGates: ['budget'] }));
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(
      await kit.run(['owner', 'decide', 'T1', '--option', '1']),
      /^REFUSED T1's card asks owner about budget, a security gate \[securityGates\], and has no security verdict: owner answers it only with one \(core rule 9\)/,
    );
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual(await asksOf(kit, 'alpha'), []);
  });
});

/** `cards()` on a team whose owner enrolled a key with the fake adapter, the world answering its prompts. */
async function provedCards(world: OwnerProofWorld = ownerProofWorld()): Promise<{ kit: CliHarness; options: RunOptions }> {
  const kit = await cards();
  const adapter = fakeOwnerProof(world);
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  world.prompts.length = 0;
  await kit.files.write(CONFIG_PATH, formatConfig({ ...TEAM, owner: { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } } }));
  return { kit, options: { ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

describe('teamrig owner decide with the owner proof (T4758)', () => {
  const read = cardDigest(TEST_OWNER_CARD);

  it("keeps the owner's signed proof of the answer on the Decided, bound to the task and the card read", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedCards(world);
    ok(await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', read], options));
    assert.equal(world.prompts.length, 1);
    const event = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.equal(event?.type, 'update');
    if (event?.type !== 'update') return;
    assert.equal(event.decided, true);
    assert.deepEqual(event.ownerProof?.challenge.act, ['owner', 'decide', 'app/T1', '--option', '2']);
    assert.equal(event.ownerProof?.challenge.cardDigest, read);
  });

  it("signs the commit an approval card names with the owner's yes, and none on a card that names none (T5900)", async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedCards(world);
    const sha = 'a'.repeat(40);
    ok(await kit.run(['set', 'T3', '--status', 'waiting', '--waits', 'approval:owner', '--note', 'the commit', ...TEST_CARD_FLAGS, '--commit', sha, '--session', 'lead']));
    ok(await kit.run(['owner', 'decide', 'T3', '--approve', '--read', cardDigest(TEST_CARD)], options));
    const approved = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.equal(approved?.type === 'update' ? approved.ownerProof?.challenge.commit : 'not an update', sha);
    ok(await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', read], options));
    const decided = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.equal(decided?.type === 'update' ? decided.ownerProof?.challenge.commit : 'not an update', null);
  });

  it('refuses a --commit the card does not name before any gesture is asked, and signs the one it names (T7742)', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedCards(world);
    const sha = 'b'.repeat(40);
    await askApprovalOf(kit, sha);
    const before = kit.files.get(EVENTS_PATH);
    const approve = ['owner', 'decide', 'T3', '--approve', '--read', cardDigest(TEST_CARD), '--commit'];
    assertRefused(await kit.run([...approve, 'a'.repeat(40)], options), /^REFUSED --commit a{40} is not the commit T3's card asks to approve/);
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    ok(await kit.run([...approve, sha], options));
    assert.equal(world.prompts.length, 1);
    const event = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.equal(event?.type === 'update' ? event.ownerProof?.challenge.commit : 'not an update', sha);
  });

  it('takes an upper-case --read as the same digest, signing it in lower case with one gesture (T5911)', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedCards(world);
    ok(await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', read.toUpperCase()], options));
    assert.equal(world.prompts.length, 1);
    const event = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.equal(event?.type === 'update' ? event.ownerProof?.challenge.cardDigest : 'not an update', read);
  });

  it('refuses an answer without --read while the proof is on, asking no gesture and writing nothing', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedCards(world);
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(await kit.run(['owner', 'decide', 'T1', '--option', '2'], options), /^REFUSED teamrig owner decide needs --read <cardDigest> while the owner proof is on/);
    assert.deepEqual(world.prompts, []);
    assert.equal(kit.files.get(EVENTS_PATH), before);
  });

  it('refuses a declined gesture, the card staying in the decision queue', async () => {
    const world = ownerProofWorld();
    const { kit, options } = await provedCards(world);
    world.gesture = 'decline';
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(
      await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', read], options),
      /^REFUSED the owner declined the proof at the prompt; T1 stays in the decision queue$/,
    );
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.match(await showOf(kit, 'T1'), /\(waiting: decision owner; pricing\)$/m);
  });

  it('refuses every answer while an enrolled key has no proved adapter to sign with (turned down, never off)', async () => {
    const { kit } = await provedCards();
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(
      await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', read]),
      /^REFUSED the owner proof is turned down: owner.proof.adapter's key cannot sign on this system now; T1 stays in the decision queue$/,
    );
    assert.equal(kit.files.get(EVENTS_PATH), before);
  });

  it("refuses a session's update --decided once a key was enrolled, on or turned down, so the owner's own answer clears the gate (T5908 G2)", async () => {
    const { kit, options } = await provedCards();
    const before = kit.files.get(EVENTS_PATH);
    const refusal = /^REFUSED the owner proof is (on|turned down), so no session records a Decided on T1: the owner answers its card with owner decide/;
    assertRefused(await kit.run(['update', 'T1', '--decided', '--note', 'owner decided: go', '--session', 'lead'], options), refusal);
    assertRefused(await kit.run(['update', 'T1', '--decided', '--note', 'owner decided: go', '--session', 'lead']), refusal);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    ok(await kit.run(['owner', 'decide', 'T1', '--option', '2', '--read', read], options));
  });

  it('asks nothing and keeps no proof on a team with no key enrolled', async () => {
    const world = ownerProofWorld();
    const kit = await cards();
    ok(await kit.run(['owner', 'decide', 'T1', '--option', '2'], { ownerProof: () => fakeOwnerProof(world) }));
    assert.deepEqual(world.prompts, []);
    const event = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.equal(event?.type === 'update' ? event.ownerProof : 'not an update', undefined);
  });
});

describe('teamrig owner later (T4078)', () => {
  it("puts the card off as the owner's Later to 09:00 tomorrow on the team's clock and tells the session with no wake", async () => {
    const kit = await cards();
    const result = ok(await kit.run(['owner', 'later', 'T1', '--until', 'tomorrow']));
    assert.deepEqual(result.stdout, [
      'LATER T1 waiting, p2, owner alpha, from alpha | Ship the CLI (waiting: decision owner · until Wed 01-09 09:00 UTC; pricing)',
    ]);
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'put off until 2030-01-09 09:00 UTC']);
    const line = ownerLaterLine('owner', 'T1', '2030-01-09 09:00 UTC');
    assert.deepEqual(result.stderr, [`NOTE alpha has an inbox line: ${line}`]);
    assert.deepEqual(await inboxOf(kit, 'alpha'), [`- 2030-01-08 10:00 UTC owner: ${line}`]);
    assert.deepEqual(await asksOf(kit, 'alpha'), []);
  });

  it('reads n hours from now, next Monday and a typed time', async () => {
    const kit = await cards();
    ok(await kit.run(['owner', 'later', 'T1', '--until', 'in-1h']));
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'put off until 2030-01-08 11:00 UTC']);
    ok(await kit.run(['owner', 'later', 'T1', '--until', 'monday']));
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'put off until 2030-01-14 09:00 UTC']);
    ok(await kit.run(['owner', 'later', 'T3', '--until', '2030-01-08 15:30']));
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'put off until 2030-01-08 15:30 UTC']);
  });

  it('refuses a time gone by, a task on no owner wait and an --until it cannot read, writing nothing', async () => {
    const kit = await cards();
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(await kit.run(['owner', 'later', 'T1', '--until', '09:00']), /^REFUSED /);
    assertRefused(await kit.run(['owner', 'later', 'T2', '--until', 'tomorrow']), /^REFUSED T2 waits on no decision or approval of owner: only such a card is put off/);
    for (const until of [['--until', 'someday'], ['--until', 'in-0h'], []]) {
      assert.equal((await kit.run(['owner', 'later', 'T1', ...until])).code, EXIT.usage, until.join(' '));
    }
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual(await inboxOf(kit, 'alpha'), []);
  });
});

/** What Claude Code sets for an agent's tool call, a script that call runs and a hook command. */
const UNDER_CLAUDE_CODE: RunOptions = { env: { CLAUDECODE: '1' } };

/** `/teamrig <args>` typed in the harness's tab: the plugin's mod runs it with Claude Code's own environment. */
function typed(kit: CliHarness, args: string): Promise<CliResult> {
  return kit.run(['hook', 'slash-command'], { stdin: JSON.stringify({ session_id: CLAUDE_SESSION, cwd: APP, args, origin: 'composer' }) });
}

describe('teamrig owner where an agent runs it (T1780)', () => {
  it("refuses a Note and a Next under CLAUDECODE, writing nothing and telling nobody", async () => {
    const kit = await team();
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(
      await kit.run(['owner', 'note', 'T1', '--text', 'ship it'], UNDER_CLAUDE_CODE),
      /^REFUSED teamrig owner note acts as the owner, so it is refused where an agent runs it \(CLAUDECODE is set: an agent's tool call, a script it runs or a hook\); the owner presses Note in the pane or types \/teamrig owner note in a tab$/,
    );
    assertRefused(await kit.run(['owner', 'next', 'T1'], UNDER_CLAUDE_CODE), /^REFUSED teamrig owner next acts as the owner, .*; the owner presses Next in the pane or types \/teamrig owner next in a tab$/);
    assertRefused(
      await kit.run(['owner', 'decide', 'T1', '--option', '1'], UNDER_CLAUDE_CODE),
      /^REFUSED teamrig owner decide acts as the owner, .*; the owner presses an option, Approve or Decline in the pane or types \/teamrig owner decide in a tab$/,
    );
    assertRefused(await kit.run(['owner', 'later', 'T1', '--until', 'tomorrow'], UNDER_CLAUDE_CODE), /^REFUSED teamrig owner later acts as the owner, .*; the owner presses Later in the pane/);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual([...(await inboxOf(kit, 'alpha')), ...(await inboxOf(kit, 'lead'))], []);
    assert.deepEqual([...(await asksOf(kit, 'alpha')), ...(await asksOf(kit, 'lead'))], []);
  });

  it("refuses a Note and a Next on a host that tells no agent's run from the person's, with the host's reason, and under a shipped host's mark there", async () => {
    const kit = await team();
    const before = kit.files.get(EVENTS_PATH);
    assertRefused(
      await kit.run(['owner', 'note', 'T1', '--text', 'ship it'], { host: NO_SESSION_HOST }),
      /^REFUSED teamrig owner note is for the person alone, so it is refused on a host where an agent's run cannot be told from theirs \(no session of the host is told\); the host's adapter must name a mark of an agent's run in its declaration's sessionVariables\.marks and fill its session launcher port$/,
    );
    assertRefused(await kit.run(['owner', 'next', 'T1'], { host: NO_MARK_HOST }), /^REFUSED teamrig owner next is for the person alone, .* \(its session launcher names no mark of an agent's run\); /);
    assertRefused(await kit.run(['owner', 'note', 'T1', '--text', 'ship it'], { ...UNDER_CLAUDE_CODE, host: NO_SESSION_HOST }), /^REFUSED teamrig owner note acts as the owner, .* \(CLAUDECODE is set: /);
    assert.equal(kit.files.get(EVENTS_PATH), before);
    assert.deepEqual([...(await asksOf(kit, 'alpha')), ...(await asksOf(kit, 'lead'))], []);
    assert.match(ok(await kit.run(['owner', 'next', 'T1', '--preview'], { host: NO_SESSION_HOST })).stdout.join('\n'), /^PREVIEW owner next T1: /);
  });

  it('still previews a Next, which writes nothing, and takes an empty CLAUDECODE as unset', async () => {
    const kit = await team();
    const preview = ok(await kit.run(['owner', 'next', 'T1', '--preview'], UNDER_CLAUDE_CODE));
    assert.match(preview.stdout.join('\n'), /^PREVIEW owner next T1: goes to the top of alpha's list/);
    ok(await kit.run(['owner', 'note', 'T1', '--text', 'ship it'], { env: { CLAUDECODE: '' } }));
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'ship it']);
  });

  it('writes a Note and a Next the owner types as /teamrig in a tab', async () => {
    const kit = await team();
    const noted = ok(await typed(kit, 'owner note T1 --text "the demo is at noon"'));
    assert.match(noted.stdout.join('\n'), /^NOTED T1 /);
    assert.deepEqual(lastEventOf(kit), ['owner', 'update', 'the demo is at noon']);
    const next = ok(await typed(kit, 'owner next T1'));
    assert.match(next.stdout.join('\n'), /^NEXT T1 open, p2, pinned, /);
    assert.deepEqual(await asksOf(kit, 'alpha'), [['owner', ownerNextLine('owner', 'T1')]]);
  });
});

describe("teamrig owner on another team's task (T1298)", () => {
  it("writes in that team's register, wakes its session there and tells that team's lead, naming the task <team>/T<id>", async () => {
    const kit = await treeHarness();
    ok(await kit.run(['add', '--title', 'Ship login', '--description', 'what and why', '--priority', 'p2', '--session', 'front'], { env: { TEAMRIG_TEAM: 'web' } }));
    const preview = ok(await kit.run(['owner', 'next', 'web/T1', '--preview']));
    assert.deepEqual(preview.stdout, ["PREVIEW owner next web/T1: goes to the top of web/front's list, web/front is woken, the lead (web/lead) is told; nothing written"]);
    const result = ok(await kit.run(['owner', 'next', 'web/T1']));
    assert.deepEqual(result.stdout, ['NEXT web/T1 open, p2, pinned, owner front, from front | Ship login']);
    assert.deepEqual(lastEventOf(kit, teamEventsOf('web')), ['owner', 'update', null]);
    assert.equal(kit.files.get(EVENTS_PATH), undefined);
    const wake = ownerNextLine('owner', 'web/T1');
    assert.deepEqual(await asksOf(kit, 'front', join(teamHomeOf('web'), 'state', 'wake-asks')), [['owner', wake]]);
    assert.match(kit.files.get(teamInboxOf('web', 'front')) ?? '', new RegExp(`owner: ${wake}\\n$`));
    assert.match(kit.files.get(teamInboxOf('web', 'lead')) ?? '', /owner: owner put web\/T1 next on web\/front's list: Ship login\n$/);
    const noted = ok(await kit.run(['owner', 'note', 'web/T1', '--text', 'ship it before the demo']));
    assert.match(noted.stdout[0] ?? '', /^NOTED web\/T1 /);
    assert.deepEqual(lastEventOf(kit, teamEventsOf('web')), ['owner', 'update', 'ship it before the demo']);
  });
});
