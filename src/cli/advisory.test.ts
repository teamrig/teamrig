import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../core/guards.ts';
import { CliHarness, EVENTS_PATH, TEAM } from '../testing/cli-harness.ts';
import { FakeGh, type FakeAdvisory } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';

const GITHUB_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web'] } };
const AS_ALPHA = { env: { TEAMRIG_SESSION: 'alpha' } };
const AS_LEAD = { env: { TEAMRIG_SESSION: 'lead' } };
const READ_LOGIN = 'ACCESS acme: read with the token saved as teamrig-gh-acme';
const WRITE_LOGIN = 'ACCESS acme: writes with the token saved as teamrig-gh-acme';

const DRAFT: FakeAdvisory = { id: 'GHSA-2345-6789-cfgh', state: 'draft', summary: 'Guard: hold every key', users: ['carol'], teams: ['core'] };
const TRIAGE: FakeAdvisory = { id: 'GHSA-jmpq-rvwx-2345', state: 'triage', summary: 'Hook: read every path', users: [], teams: [] };
const PUBLISHED: FakeAdvisory = { id: 'GHSA-6789-cfgh-jmpq', state: 'published', summary: 'Old one', users: [], teams: [] };

/** A gh whose acme/web holds an open draft, an open report in triage and a published advisory. */
function advisoryGh(): FakeGh {
  return new FakeGh().holdsAdvisories('acme/web', [DRAFT, TRIAGE, PUBLISHED]);
}

/** The logins on each advisory acme/web holds now, by id. */
function usersOf(gh: FakeGh): Record<string, readonly string[]> {
  return Object.fromEntries(gh.advisoriesOf('acme/web').map((advisory) => [advisory.id, advisory.users]));
}

/** A team whose T1, alpha's, waits on the lead's approval, answered with `answer` when one is given. */
async function approvedKit(answer: string | undefined): Promise<CliHarness> {
  const kit = new CliHarness(GITHUB_TEAM);
  const added = await kit.run(['add', '--title', 'Give David the reports', '--description', 'what and why', '--priority', 'p1'], AS_ALPHA);
  assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
  const set = await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'approval:lead', '--note', 'add davidp on the open advisories'], AS_ALPHA);
  assert.equal(set.code, EXIT.ok, set.stderr.join('\n'));
  if (answer !== undefined) {
    const approved = await kit.run(['approve', 'T1', '--note', answer], AS_LEAD);
    assert.equal(approved.code, EXIT.ok, approved.stderr.join('\n'));
  }
  return kit;
}

describe('teamrig github advisory collaborators (T7373)', () => {
  it('previews the open advisories to change, reading only, and writes nothing anywhere', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const log = kit.files.get(EVENTS_PATH);
    const gh = advisoryGh();
    const result = await kit.run(['github', 'advisory', 'collaborators', '--add', 'davidp'], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [
      READ_LOGIN,
      'REPO acme/web: 2 open advisory(ies) to change, 0 already as asked',
      'ADD davidp GHSA-jmpq-rvwx-2345 (triage): Hook: read every path',
      'ADD davidp GHSA-2345-6789-cfgh (draft): Guard: hold every key',
      'PREVIEW nothing was written; teamrig github advisory collaborators --add davidp --yes makes the changes above',
    ]);
    assert.deepEqual(usersOf(gh), { [DRAFT.id]: ['carol'], [TRIAGE.id]: [], [PUBLISHED.id]: [] });
    assert.equal(kit.files.get(EVENTS_PATH), log);
  });

  it('refuses neither --add nor --remove, both, and a login of no login shape', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const gh = advisoryGh();
    const neither = await kit.run(['github', 'advisory', 'collaborators'], { ...AS_ALPHA, gh });
    assert.equal(neither.code, EXIT.refused);
    assert.match(neither.stdout.join('\n'), /give exactly one of --add <login> or --remove <login>/u);
    const both = await kit.run(['github', 'advisory', 'collaborators', '--add', 'davidp', '--remove', 'carol'], { ...AS_ALPHA, gh });
    assert.equal(both.code, EXIT.refused);
    const bad = await kit.run(['github', 'advisory', 'collaborators', '--remove', '-bad-'], { ...AS_ALPHA, gh });
    assert.equal(bad.code, EXIT.refused);
    assert.match(bad.stdout.join('\n'), /--remove "-bad-" is no login/u);
    assert.deepEqual(gh.ran, []);
  });

  it("refuses alpha's --add --yes without --task, and with a task its lead approved for another login", async () => {
    const bare = await approvedKit('add davidp');
    const gh = advisoryGh();
    const noTask = await bare.run(['github', 'advisory', 'collaborators', '--add', 'davidp', '--yes'], { ...AS_ALPHA, gh });
    assert.equal(noTask.code, EXIT.usage);
    assert.match([...noTask.stdout, ...noTask.stderr].join('\n'), /--task/u);
    const other = await approvedKit('add someoneelse');
    const wrong = await other.run(['github', 'advisory', 'collaborators', '--add', 'davidp', '--yes', '--task', 't1'], { ...AS_ALPHA, gh });
    assert.equal(wrong.code, EXIT.refused);
    assert.match(wrong.stdout.join('\n'), /the approval of T1 does not name davidp: .*nothing was read or written/u);
    assert.deepEqual(gh.ran, []);
  });

  it('adds the login on every open advisory with the task its lead approved naming it, every other seat kept', async () => {
    const kit = await approvedKit('add davidp');
    const gh = advisoryGh();
    const result = await kit.run(['github', 'advisory', 'collaborators', '--add', 'davidp', '--yes', '--task', 'T1'], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(result.stdout[0], WRITE_LOGIN);
    assert.deepEqual(result.stdout.slice(-1), ['WROTE 2 advisory change(s)']);
    assert.deepEqual(usersOf(gh), { [DRAFT.id]: ['carol', 'davidp'], [TRIAGE.id]: ['davidp'], [PUBLISHED.id]: [] });
    assert.deepEqual(gh.advisoriesOf('acme/web').find((advisory) => advisory.id === DRAFT.id)?.teams, ['core']);
  });

  it('lets the lead, who has no leader, add alone, and a removal go with no task', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const gh = advisoryGh();
    const added = await kit.run(['github', 'advisory', 'collaborators', '--add', 'davidp', '--yes', '--advisory', DRAFT.id.toLowerCase()], { ...AS_LEAD, gh });
    assert.equal(added.code, EXIT.ok, [...added.stdout, ...added.stderr].join('\n'));
    const removed = await kit.run(['github', 'advisory', 'collaborators', '--remove', 'carol', '--yes'], { ...AS_ALPHA, gh });
    assert.equal(removed.code, EXIT.ok, [...removed.stdout, ...removed.stderr].join('\n'));
    assert.deepEqual(removed.stdout.slice(-2), ['REMOVE carol GHSA-2345-6789-cfgh (draft): Guard: hold every key', 'WROTE 1 advisory change(s)']);
    assert.deepEqual(usersOf(gh), { [DRAFT.id]: ['davidp'], [TRIAGE.id]: [], [PUBLISHED.id]: [] });
  });

  it('exits 1 naming what was done when a write fails, and prints the OFF line for a team with no repositories', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const gh = advisoryGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Server Error (HTTP 502)\n' });
    const failed = await kit.run(['github', 'advisory', 'collaborators', '--remove', 'carol', '--yes'], { ...AS_ALPHA, gh });
    assert.equal(failed.code, EXIT.failed);
    assert.match(failed.stdout.join('\n'), /^FAILED acme\/web: 0 of 1 advisory\(ies\) changed, then: .*a rerun changes the rest$/mu);
    assert.deepEqual(usersOf(gh)[DRAFT.id], ['carol']);
    const none = await new CliHarness(TEAM).run(['github', 'advisory', 'collaborators', '--add', 'davidp'], { ...AS_ALPHA, gh: advisoryGh() });
    assert.equal(none.code, EXIT.ok);
    assert.deepEqual(none.stdout, ['OFF no repository to read: list them as "owner/name" under github.repos in the team config; nothing was read or written']);
  });
});
