import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { APP, CliHarness, EVENTS_PATH, TEAM } from '../testing/cli-harness.ts';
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

describe('teamrig github advisory accept (T7616)', () => {
  /** The state of each advisory acme/web holds now, by id. */
  function statesOf(gh: FakeGh): Record<string, string> {
    return Object.fromEntries(gh.advisoriesOf('acme/web').map((advisory) => [advisory.id, advisory.state]));
  }

  it('previews the report to accept, reading only, and writes nothing anywhere', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const log = kit.files.get(EVENTS_PATH);
    const gh = advisoryGh();
    const result = await kit.run(['github', 'advisory', 'accept', '--advisory', TRIAGE.id], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [
      READ_LOGIN,
      'ACCEPT acme/web GHSA-jmpq-rvwx-2345 (triage to draft): Hook: read every path',
      'PREVIEW nothing was written; teamrig github advisory accept --advisory GHSA-jmpq-rvwx-2345 --repo acme/web --yes accepts it',
    ]);
    assert.equal(statesOf(gh)[TRIAGE.id], 'triage');
    assert.equal(kit.files.get(EVENTS_PATH), log);
  });

  it("refuses alpha's --yes without --task, and with a task its lead approved for another advisory", async () => {
    const bare = await approvedKit(`accept ${TRIAGE.id}`);
    const gh = advisoryGh();
    const noTask = await bare.run(['github', 'advisory', 'accept', '--advisory', TRIAGE.id, '--yes'], { ...AS_ALPHA, gh });
    assert.equal(noTask.code, EXIT.usage);
    const other = await approvedKit(`accept ${DRAFT.id}`);
    const wrong = await other.run(['github', 'advisory', 'accept', '--advisory', TRIAGE.id, '--yes', '--task', 'T1'], { ...AS_ALPHA, gh });
    assert.equal(wrong.code, EXIT.refused);
    assert.match(wrong.stdout.join('\n'), /the approval of T1 does not name GHSA-jmpq-rvwx-2345: .*nothing was read or written/u);
    assert.deepEqual(gh.ran, []);
  });

  it('accepts the report on the task its lead approved naming it, and a rerun leaves the draft as it is', async () => {
    const kit = await approvedKit(`accept ${TRIAGE.id}`);
    const gh = advisoryGh();
    const accept = ['github', 'advisory', 'accept', '--advisory', TRIAGE.id, '--yes', '--task', 'T1'];
    const result = await kit.run(accept, { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [WRITE_LOGIN, 'ACCEPT acme/web GHSA-jmpq-rvwx-2345 (triage to draft): Hook: read every path', 'WROTE GHSA-jmpq-rvwx-2345 accepted as a draft']);
    assert.deepEqual(statesOf(gh), { [DRAFT.id]: 'draft', [TRIAGE.id]: 'draft', [PUBLISHED.id]: 'published' });
    const again = await kit.run(accept, { ...AS_ALPHA, gh });
    assert.equal(again.code, EXIT.ok);
    assert.deepEqual(again.stdout.slice(-1), ['UNCHANGED acme/web GHSA-jmpq-rvwx-2345: already a draft: Hook: read every path']);
  });

  it('exits 1 for an advisory no listed repository holds open, and when the accept fails', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const missing = await kit.run(['github', 'advisory', 'accept', '--advisory', PUBLISHED.id], { ...AS_LEAD, gh: advisoryGh() });
    assert.equal(missing.code, EXIT.failed);
    assert.deepEqual(missing.stdout.slice(-1), ['FAILED no open advisory GHSA-6789-cfgh-jmpq (in triage or a draft) in acme/web that this access can see']);
    const gh = advisoryGh().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'gh: Server Error (HTTP 502)\n' });
    const failed = await kit.run(['github', 'advisory', 'accept', '--advisory', TRIAGE.id, '--yes'], { ...AS_LEAD, gh });
    assert.equal(failed.code, EXIT.failed);
    assert.match(failed.stdout.join('\n'), /^FAILED acme\/web: /mu);
    assert.equal(statesOf(gh)[TRIAGE.id], 'triage');
  });
});

describe('teamrig github advisory answer (T8118)', () => {
  const TEXT = 'Thank you for the report. We plan a fix.';
  const FILE = join(APP, 'answer.md');
  const ANSWER = ['github', 'advisory', 'answer', '--advisory', TRIAGE.id, '--body-file', 'answer.md'];

  function printedBy(result: { readonly stdout: readonly string[]; readonly stderr: readonly string[] }): string {
    return [...result.stdout, ...result.stderr].join('\n');
  }

  /** The code a preview of the answer prints, as the leader's own preview would. */
  async function previewCode(kit: CliHarness, gh: FakeGh): Promise<string> {
    const preview = await kit.run(ANSWER, { ...AS_LEAD, gh });
    assert.equal(preview.code, EXIT.ok, printedBy(preview));
    return preview.stdout.find((line) => line.startsWith('CODE '))?.slice('CODE '.length) ?? '';
  }

  /** The approved team with the answer's file, its approval's note naming the advisory and the code of the answer. */
  async function answerKit(gh: FakeGh): Promise<CliHarness> {
    const first = new CliHarness(GITHUB_TEAM);
    await first.files.write(FILE, TEXT);
    const kit = await approvedKit(`answer ${TRIAGE.id} ${await previewCode(first, gh)}`);
    await kit.files.write(FILE, TEXT);
    return kit;
  }

  it('previews the text, its readers and the code, and posts nothing', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await kit.files.write(FILE, `${TEXT}\r\n`);
    const log = kit.files.get(EVENTS_PATH);
    const gh = advisoryGh();
    const result = await kit.run(ANSWER, { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, printedBy(result));
    assert.equal(result.stdout[0], READ_LOGIN);
    assert.ok(result.stdout.includes(`  | ${TEXT}`));
    assert.match(result.stdout.join('\n'), /^CODE [0-9a-f]{32}$/mu);
    assert.match(result.stdout.at(-1) ?? '', /^PREVIEW nothing was posted; .* --yes posts it, once an approval names the advisory and the code$/u);
    assert.deepEqual(gh.advisoryThreadOf('acme/web', TRIAGE.id), []);
    assert.equal(kit.files.get(EVENTS_PATH), log);
  });

  it('posts the very text it showed for a file that starts with two byte order marks', async () => {
    const gh = advisoryGh();
    const kit = await answerKit(gh);
    const mark = String.fromCodePoint(0xfeff);
    await kit.files.write(FILE, `${mark}${mark}${TEXT}`);
    const result = await kit.run([...ANSWER, '--yes', '--task', 'T1'], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, printedBy(result));
    assert.ok(result.stdout.includes(`  | ${TEXT}`));
    assert.deepEqual(gh.advisoryThreadOf('acme/web', TRIAGE.id), [TEXT]);
  });

  it('posts the text once on the task whose approval names the advisory and the code', async () => {
    const gh = advisoryGh();
    const kit = await answerKit(gh);
    const result = await kit.run([...ANSWER, '--yes', '--task', 'T1'], { ...AS_ALPHA, gh });
    assert.equal(result.code, EXIT.ok, printedBy(result));
    assert.equal(result.stdout[0], WRITE_LOGIN);
    assert.equal(result.stdout.at(-1), `POSTED acme/web ${TRIAGE.id}: comment 1, read back as approved`);
    const again = await kit.run([...ANSWER, '--yes', '--task', 'T1'], { ...AS_ALPHA, gh });
    assert.equal(again.code, EXIT.ok, printedBy(again));
    assert.equal(again.stdout.at(-1), `UNCHANGED acme/web ${TRIAGE.id}: the thread already holds this answer as comment 1`);
    assert.deepEqual(gh.advisoryThreadOf('acme/web', TRIAGE.id), [TEXT]);
  });

  it('refuses the approved answer once its text or its readers changed', async () => {
    const gh = advisoryGh();
    const kit = await answerKit(gh);
    const wider = new FakeGh().holdsAdvisories('acme/web', [{ ...TRIAGE, users: ['eve'] }]);
    const seat = await kit.run([...ANSWER, '--yes', '--task', 'T1'], { ...AS_ALPHA, gh: wider });
    assert.equal(seat.code, EXIT.refused);
    assert.match(printedBy(seat), /the approval of T1 does not name [0-9a-f]{32}: .*nothing was posted/u);
    await kit.files.write(FILE, `${TEXT} Soon.`);
    const text = await kit.run([...ANSWER, '--yes', '--task', 'T1'], { ...AS_ALPHA, gh });
    assert.equal(text.code, EXIT.refused);
    assert.deepEqual([...wider.advisoryThreadOf('acme/web', TRIAGE.id), ...gh.advisoryThreadOf('acme/web', TRIAGE.id)], []);
  });

  it('lets the lead, who has no leader, post only with the code of the preview', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await kit.files.write(FILE, TEXT);
    const gh = advisoryGh();
    const bare = await kit.run([...ANSWER, '--yes'], { ...AS_LEAD, gh });
    assert.equal(bare.code, EXIT.refused);
    assert.match(printedBy(bare), /give --code [0-9a-f]{32} once you have read the text/u);
    const posted = await kit.run([...ANSWER, '--yes', '--code', await previewCode(kit, gh)], { ...AS_LEAD, gh });
    assert.equal(posted.code, EXIT.ok, printedBy(posted));
    assert.deepEqual(gh.advisoryThreadOf('acme/web', TRIAGE.id), [TEXT]);
  });

  it('refuses, running no gh, --resend without --yes, a kept file, and a text that is empty, secret or names a task id', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    const gh = advisoryGh();
    /** Built at runtime so no secret-shaped literal sits in the source. */
    const secret = ['ghp', '_', 'a'.repeat(36)].join('');
    const cases: ReadonlyArray<readonly [string, readonly string[], RegExp]> = [
      [TEXT, [...ANSWER, '--resend'], /REFUSED --resend posts an answer whose end is unknown again/u],
      [TEXT, ['github', 'advisory', 'answer', '--advisory', TRIAGE.id, '--body-file', '.env'], /REFUSED --body-file names a file the secret guard keeps/u],
      [' \n', ANSWER, /REFUSED --body-file is empty/u],
      [`key ${secret}`, ANSWER, /REFUSED --body-file looks like it holds a secret/u],
      ['Fixed in T12', ANSWER, /REFUSED --body-file names the task id T12/u],
    ];
    for (const [text, argv, words] of cases) {
      await kit.files.write(FILE, text);
      const result = await kit.run(argv, { ...AS_ALPHA, gh });
      assert.equal(result.code, EXIT.refused, printedBy(result));
      assert.match(printedBy(result), words);
      assert.ok(!printedBy(result).includes(secret));
    }
    assert.deepEqual(gh.ran, []);
  });

  it('exits 1 for a published advisory, whose thread takes no answer', async () => {
    const kit = new CliHarness(GITHUB_TEAM);
    await kit.files.write(FILE, TEXT);
    const result = await kit.run(['github', 'advisory', 'answer', '--advisory', PUBLISHED.id, '--body-file', 'answer.md'], { ...AS_LEAD, gh: advisoryGh() });
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.stdout.at(-1), `FAILED no open advisory ${PUBLISHED.id} (in triage or a draft) in acme/web that this access can see`);
  });
});
