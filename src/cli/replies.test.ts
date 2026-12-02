import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { parseClocks } from '../sync/clock.ts';
import { CliHarness, TEAM, TEAM_HOME } from '../testing/cli-harness.ts';
import { commentNode, FakeGh, ghIssue } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';

const HOUR = 3_600_000;
const REPLIES = join(TEAM_HOME, 'state', 'replies.json');
const GITHUB_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web'] } };

/** A replies file holding a bug of lead's (#9, waiting since `since`) and a feature ask of bravo's (#4, since an hour later). */
function holdClocks(kit: CliHarness, since: number, assignedTo = ''): Promise<void> {
  const row = (number: number, kind: string, owner: string, at: number, assigned: string): JsonRecord => ({
    tracker: 'github',
    repo: 'acme/web',
    ref: `gh:acme/web#${number}`,
    kind,
    owner,
    title: `Thread ${number}`,
    author: 'stranger',
    assignedTo: assigned,
    since: at,
  });
  return kit.files.write(REPLIES, JSON.stringify({ v: 2, clocks: [row(9, 'bug', 'lead', since, assignedTo), row(4, 'feature', 'bravo', since + HOUR, '')] }));
}

function inboxOf(kit: CliHarness, id: string): string {
  return kit.files.get(join(TEAM_HOME, 'state', 'inbox', `${id}.md`)) ?? '';
}

describe('teamrig replies (T5797)', () => {
  it("lists the caller's owed replies, first due first, and every session's with --all", async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await holdClocks(kit, kit.clock.now());
    kit.clock.advance(25 * HOUR);

    const own = await kit.run(['replies', '--session', 'lead']);
    assert.equal(own.code, EXIT.ok, own.stderr.join('\n'));
    assert.equal(own.stdout[0], 'REPLIES OWED 1 by lead, first due first:');
    assert.match(own.stdout[1] ?? '', /^ {2}gh:acme\/web#9 \(bug, lead\) "Thread 9" by stranger: waited 25 h, LATE, was due /);

    const all = await kit.run(['replies', '--all', '--session', 'lead']);
    assert.deepEqual(all.stdout.slice(1).map((line) => line.trim().split(' ')[0]), ['gh:acme/web#9', 'gh:acme/web#4'], 'the bug due at 24 h before the feature at 72 h');
  });

  it('says so in one line when the caller owes none', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const result = await kit.run(['replies', '--session', 'alpha']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, ['NO REPLIES OWED by alpha: no thread waits on an answer of ours']);
  });

  it('assigns a wait to a session, which then owes it and is told once, unwoken', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await holdClocks(kit, kit.clock.now());
    const result = await kit.run(['replies', 'assign', 'gh:acme/web#9', '--to', 'alpha', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(result.stdout, ['ASSIGNED gh:acme/web#9 to alpha in place of lead, until this wait ends']);
    assert.equal(parseClocks(kit.files.get(REPLIES) ?? '').get('gh:acme/web#9')?.assignedTo, 'alpha');
    assert.match(inboxOf(kit, 'alpha'), /lead: lead assigned you the answer gh:acme\/web#9 waits on \(bug\)/);

    const owed = await kit.run(['replies', '--session', 'alpha']);
    assert.match(owed.stdout[1] ?? '', /gh:acme\/web#9 \(bug, alpha, assigned from lead\)/);
    assert.equal((await kit.run(['replies', '--session', 'lead'])).stdout[0], 'NO REPLIES OWED by lead: no thread waits on an answer of ours');
  });

  it('gives a wait back to its routed owner, clearing the assignment', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await holdClocks(kit, kit.clock.now(), 'alpha');
    const result = await kit.run(['replies', 'assign', 'gh:acme/web#9', '--to', 'lead', '--session', 'lead']);
    assert.deepEqual(result.stdout, ['ASSIGNED gh:acme/web#9 back to lead, its routed owner, until this wait ends']);
    assert.equal(parseClocks(kit.files.get(REPLIES) ?? '').get('gh:acme/web#9')?.assignedTo, '');
    assert.equal(inboxOf(kit, 'lead'), '', 'the caller is not told of its own assignment');
  });

  it('refuses a ref no clock runs on, and a session outside the roster, writing nothing', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await holdClocks(kit, kit.clock.now());
    const before = kit.files.get(REPLIES);
    const unknownRef = await kit.run(['replies', 'assign', 'gh:acme/web#77', '--to', 'alpha', '--session', 'lead']);
    assert.equal(unknownRef.code, EXIT.refused);
    assert.match(unknownRef.stdout.join('\n'), /^REFUSED no thread gh:acme\/web#77 waits on an answer of ours; teamrig replies --all lists the refs/);
    const unknownSession = await kit.run(['replies', 'assign', 'gh:acme/web#9', '--to', 'nobody', '--session', 'lead']);
    assert.equal(unknownSession.code, EXIT.refused);
    assert.equal(kit.files.get(REPLIES), before);
  });

  it('refuses a caller who leads no session, and a sub-lead moving a wait of a session it does not lead, writing nothing', async () => {
    const kit = new CliHarness({ ...GITHUB_TEAM, leads: { alpha: ['bravo'] } });
    await holdClocks(kit, kit.clock.now());
    const before = kit.files.get(REPLIES);
    const member = await kit.run(['replies', 'assign', 'gh:acme/web#4', '--to', 'alpha', '--session', 'bravo']);
    assert.equal(member.code, EXIT.refused);
    assert.match(member.stdout.join('\n'), /^REFUSED only a leader routes a reply, and bravo leads no session/);
    const subLead = await kit.run(['replies', 'assign', 'gh:acme/web#9', '--to', 'bravo', '--session', 'alpha']);
    assert.equal(subLead.code, EXIT.refused);
    assert.match(subLead.stdout.join('\n'), /^REFUSED alpha routes replies only among the sessions it leads, and lead is not among them/);
    assert.equal(kit.files.get(REPLIES), before);
    assert.equal(inboxOf(kit, 'bravo'), '', 'a refused assignment tells no one');

    const own = await kit.run(['replies', 'assign', 'gh:acme/web#4', '--to', 'alpha', '--session', 'alpha']);
    assert.equal(own.code, EXIT.ok, own.stdout.join('\n'));
    assert.equal(parseClocks(kit.files.get(REPLIES) ?? '').get('gh:acme/web#4')?.assignedTo, 'alpha', 'the sub-lead takes its member’s wait');
  });

  it('keeps the assignment through a sync while the same wait runs, and drops it once we answered and a new wait starts', async () => {
    const kit = new CliHarness({ ...TEAM, github: { repos: ['acme/web'], owners: { octocat: 'bravo' } } });
    const opened = kit.clock.now();
    const at = (hours: number): string => new Date(opened + hours * HOUR).toISOString();
    const issue = (comments: readonly JsonRecord[]): FakeGh => new FakeGh().holds('acme/web', [ghIssue('acme/web', 9, { labels: ['bug'], authorAssociation: 'NONE', author: 'stranger', createdAt: at(0), comments })]);
    const sync = async (gh: FakeGh): Promise<void> => {
      const result = await kit.run(['issue', 'sync', '--yes'], { gh });
      assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    };
    const assignedTo = (): string | undefined => parseClocks(kit.files.get(REPLIES) ?? '').get('gh:acme/web#9')?.assignedTo;

    await sync(issue([]));
    assert.equal((await kit.run(['replies', 'assign', 'gh:acme/web#9', '--to', 'alpha', '--session', 'lead'])).code, EXIT.ok);
    kit.clock.advance(2 * HOUR);
    await sync(issue([commentNode(at(1), 'NONE', 'User', { login: 'stranger' })]));
    assert.equal(assignedTo(), 'alpha', 'a follow-up is the same wait');
    kit.clock.advance(2 * HOUR);
    await sync(issue([commentNode(at(2), 'MEMBER', 'User', { login: 'octocat' }), commentNode(at(3), 'NONE', 'User', { login: 'stranger' })]));
    assert.equal(assignedTo(), '', 'our answer ended that wait; the new one goes to the routing');
  });
});
